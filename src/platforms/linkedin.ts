import { getPlatformHost, PublicationObserver, PublicationReceipt } from './runtime';
import { POST_TIMEOUT_MS, uploadTimeout, failure, markNotSent } from './delivery';
import axios from 'axios';
import { linkedinUploadUrl } from '../security/http';
import * as fs from 'fs';
import { PostData } from '../types';
import * as path from 'path';

// Check if we're running in VS Code environment


interface LinkedInMediaAsset {
    status: string;
    media: string;
}

interface LinkedInShareContent {
    shareCommentary: { text: string };
    shareMediaCategory: 'NONE' | 'IMAGE' | 'VIDEO';
    media?: LinkedInMediaAsset[];
}

interface LinkedInPostBody {
    author: string;
    lifecycleState: string;
    specificContent: { 'com.linkedin.ugc.ShareContent': LinkedInShareContent };
    visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': string };
}

const VIDEO_EXTENSIONS = new Set(['.mp4', '.avi', '.mov']);
const isVideoFile = (file: string) => VIDEO_EXTENSIONS.has(path.extname(file).toLowerCase());

const VIDEO_POLL_INTERVAL_MS = 3_000;
const VIDEO_PROCESSING_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Wait until LinkedIn has processed an uploaded video; a post made earlier may not be visible to members.
 * A token that may not read the asset can't be waited on, so the post goes ahead without the check.
 */
async function waitForVideo(assetUrn: string, accessToken: string, fileName: string): Promise<void> {
    const url = `https://api.linkedin.com/v2/assets/${encodeURIComponent(assetUrn.split(':').pop() || '')}`;
    const deadline = Date.now() + VIDEO_PROCESSING_TIMEOUT_MS;
    while (Date.now() < deadline) {
        let status: string | undefined;
        try {
            const response = await axios.get(url, {
                headers: { 'Authorization': `Bearer ${accessToken}`, 'X-Restli-Protocol-Version': '2.0.0' },
                timeout: POST_TIMEOUT_MS,
            });
            status = response.data?.recipes?.[0]?.status;
        } catch (error) {
            const code = axios.isAxiosError(error) ? error.response?.status : undefined;
            if (code === 401 || code === 403 || code === 404) return;
            // Anything else is temporary: ask again until the deadline.
        }
        if (status === 'AVAILABLE') return;
        if (status === 'CLIENT_ERROR' || status === 'SERVER_ERROR') {
            throw new Error(`LinkedIn could not process ${fileName}. Check its format, length and size.`);
        }
        await new Promise(resolve => setTimeout(resolve, VIDEO_POLL_INTERVAL_MS));
    }
    throw new Error(`LinkedIn is still processing ${fileName}, so nothing was posted. Try again later.`);
}

/** Post `text` as a comment on the member's own post, e.g. to keep a link out of the post body. */
async function addFirstComment(postUrn: string, personUrn: string, text: string, accessToken: string): Promise<string> {
    const response = await axios.post(`https://api.linkedin.com/v2/socialActions/${encodeURIComponent(postUrn)}/comments`, {
        actor: personUrn,
        object: postUrn,
        message: { text },
    }, {
        headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            'X-Restli-Protocol-Version': '2.0.0'
        }
    });
    const id = String(response.headers?.['x-restli-id'] || response.data?.$URN || response.data?.id || '');
    if (!id) throw new Error('LinkedIn returned no comment ID.');
    return id;
}

export async function shareToLinkedIn(post: PostData, accessToken?: string, callbacks?: {
    onSuccess?: (message: string) => void;
    onError?: (message: string) => void;
    onOpenLink?: (url: string) => void;
}, onPublished?: PublicationObserver, options?: { firstComment?: string }): Promise<PublicationReceipt | undefined> {
    const vscode = getPlatformHost();
    if (!accessToken) {
        // Fallback for manual sharing if no token is provided
        const shareUrl = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(vscode?.workspace.workspaceFolders?.[0]?.uri.fsPath || '')}`;

        if (!vscode && callbacks?.onOpenLink) {
            callbacks.onOpenLink(shareUrl);
        } else if (vscode) {
            vscode.env.openExternal(vscode.Uri.parse(shareUrl));
            vscode.window.showInformationMessage('Opened LinkedIn share. Copy the generated post: ' + post.text);
        }

        if (callbacks?.onSuccess) {
            callbacks.onSuccess('LinkedIn share link prepared. Copy the generated post: ' + post.text);
        }
        return;
    }

    // Once the post is public, a failure must not read as "post failed": retrying would duplicate it.
    let published = false;
    // Until the post request goes out, a failure (sign-in, media upload) has posted nothing.
    let posting = false;
    try {
        // 1. Get User URN (Profile ID) using OpenID endpoint
        const profileRes = await axios.get('https://api.linkedin.com/v2/userinfo', {
            headers: { 'Authorization': `Bearer ${accessToken}` }
        });
        const personUrn = `urn:li:person:${profileRes.data.sub}`;

        // 2. Process and Upload Media directly to LinkedIn
        const mediaAssets: LinkedInMediaAsset[] = [];
        const hasVideo = post.media?.some(isVideoFile) ?? false;

        if (post.media && post.media.length > 0) {
            if (hasVideo && post.media.length > 1) throw new Error('A LinkedIn post takes one video, or images, not both.');
            for (const filePath of post.media) {
                if (fs.existsSync(filePath)) {
                    const fileContent = fs.readFileSync(filePath);
                    const recipe = hasVideo ? 'urn:li:digitalmediaRecipe:feedshare-video' : 'urn:li:digitalmediaRecipe:feedshare-image';
                    
                    // Register the upload with LinkedIn
                    const registerRes = await axios.post('https://api.linkedin.com/v2/assets?action=registerUpload', {
                        registerUploadRequest: {
                            recipes: [recipe],
                            owner: personUrn,
                            serviceRelationships: [{
                                relationshipType: 'OWNER',
                                identifier: 'urn:li:userGeneratedContent'
                            }]
                        }
                    }, {
                        headers: { 
                            'Authorization': `Bearer ${accessToken}`,
                            'Content-Type': 'application/json'
                        }
                    });

                    const uploadMechanism = registerRes.data.value.uploadMechanism['com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest'];
                    const uploadUrl = linkedinUploadUrl(uploadMechanism.uploadUrl);
                    const assetUrn = registerRes.data.value.asset;

                    // Upload the actual file bytes to LinkedIn
                    await axios.put(uploadUrl, fileContent, {
                        headers: {
                            'Content-Type': 'application/octet-stream',
                            'Authorization': `Bearer ${accessToken}`
                        },
                        timeout: uploadTimeout(fileContent.length)
                    });
                    if (hasVideo) await waitForVideo(assetUrn, accessToken, path.basename(filePath));

                    // No title or description: LinkedIn puts them in the post's public link.
                    mediaAssets.push({ status: 'READY', media: assetUrn });
                } else {
                    throw new Error(`LinkedIn media file not found: ${path.basename(filePath)}`);
                }
            }
        }

        // 3. Create the Post on LinkedIn
        const postBody: LinkedInPostBody = {
            author: personUrn,
            lifecycleState: 'PUBLISHED',
            specificContent: {
                'com.linkedin.ugc.ShareContent': {
                    shareCommentary: { text: post.text },
                    shareMediaCategory: 'NONE'
                }
            },
            visibility: {
                'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC'
            }
        };

        // Attach media if we uploaded any
        if (mediaAssets.length > 0) {
            // From the file, not the asset URN: LinkedIn names images and videos alike (urn:li:digitalmediaAsset:C5605…).
            postBody.specificContent['com.linkedin.ugc.ShareContent'].shareMediaCategory = hasVideo ? 'VIDEO' : 'IMAGE';
            postBody.specificContent['com.linkedin.ugc.ShareContent'].media = mediaAssets;
        }

        // Final API call to publish the post
        posting = true;
        const response = await axios.post('https://api.linkedin.com/v2/ugcPosts', postBody, {
            headers: {
                'Authorization': `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
                'X-Restli-Protocol-Version': '2.0.0'
            },
            timeout: POST_TIMEOUT_MS,
        });

        const id = String(response.headers?.['x-restli-id'] || response.data?.id || '');
        if (!id) throw new Error('LinkedIn returned no post ID; check the account before retrying.');
        const receipt = { id, url: `https://www.linkedin.com/feed/update/${encodeURIComponent(id)}/` };
        published = true;
        onPublished?.(receipt);

        if (options?.firstComment) {
            const commentId = await addFirstComment(id, personUrn, options.firstComment, accessToken);
            onPublished?.({ id: commentId, url: receipt.url });
        }
        // 4. Handle Success
        const successMessage = 'Posted to LinkedIn successfully!';
        if (callbacks?.onSuccess) {
            callbacks.onSuccess(successMessage);
        } else if (vscode) {
            vscode.window.showInformationMessage(successMessage);
        }

        return receipt;
    } catch (error: unknown) {
        // Handle Errors elegantly
        let errorMessage = published ? 'The LinkedIn post was published, but its first comment failed' : 'Failed to post to LinkedIn';
        if (published && axios.isAxiosError(error) && error.response?.status === 403) {
            errorMessage += ': the token may lack permission to comment. Add the comment manually; do not republish';
        }
        const axiosErr = axios.isAxiosError(error) ? error : null;
        if (axiosErr?.response?.data?.message || axiosErr?.response?.data?.error?.message) {
            errorMessage += `: ${axiosErr.response?.data?.message || axiosErr.response?.data?.error?.message}`;
        } else if (error instanceof Error) {
            errorMessage += `: ${error.message}`;
        }

        if (callbacks?.onError) {
            callbacks.onError(errorMessage);
        } else if (vscode) {
            vscode.window.showErrorMessage(errorMessage);
        }
        throw failure(errorMessage, posting ? error : markNotSent(error));
    }
}
