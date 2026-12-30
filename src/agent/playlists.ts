import { AccountStore } from './accounts';
import { listYouTubePlaylists, YouTubePlaylist } from '../platforms/youtube';

export const playlistsNotAllowed = (id: string): string =>
    `Playlists aren't allowed for this account yet. The user can allow them in their terminal: dotshare-agent accounts connect ${id} --platform youtube --playlists`;

/** The playlists of a connected channel; the user allows this separately from uploads. */
export async function accountPlaylists(store: AccountStore, id: string): Promise<YouTubePlaylist[]> {
    if (store.get(id).platform !== 'youtube') throw new Error(`"${id}" isn't a YouTube account.`);
    const credentials = await store.freshCredentials(id);
    if (credentials.playlists !== 'yes') throw new Error(playlistsNotAllowed(id));
    return listYouTubePlaylists(async () => credentials.accessToken);
}
