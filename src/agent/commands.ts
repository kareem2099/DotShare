import { Command } from 'commander';
import * as readline from 'readline';
import axios from 'axios';
import { AccountStore } from './accounts';
import { AgentPublisher, safeError } from './publisher';
import { AgentCloud } from './cloud';
import { CREDENTIAL_FIELDS, platformSchema, accountIdSchema } from './schema';
import { startAgentServer } from './server';
import { runSetup, SetupOptions } from './setup';
import { runDoctor, formatDoctor, DoctorOptions } from './doctor';
import { AgentDrafts } from './drafts';
import { AgentTemplates } from './templates';
import { connectAccount } from './connect';
import { parseGoogleClient, revokeYouTubeToken } from '../platforms/youtube-auth';
import { AgentStats } from './stats';
import { accountPlaylists } from './playlists';
import { protectStorage, securityStatus } from '../security/manage';
import { hardenHttp } from '../security/http';
import { privateRead } from '../security/private-files';
import { readTextFile } from '../utils/read-text-file';

function parseInput(text: string): ReturnType<typeof JSON.parse> {
    try { return JSON.parse(text); }
    catch { throw new Error('Invalid JSON input. Its contents were not displayed.'); }
}

async function readInput(file: string, secret = false): Promise<string> {
    if (file !== '-') {
        if (secret) return privateRead(file, 2 * 1024 * 1024);
        try { return readTextFile(file, 2 * 1024 * 1024); }
        catch { throw new Error('Input must be a readable, regular file no larger than 2 MiB.'); }
    }
    if (process.stdin.isTTY) throw new Error('For JSON input, pipe content to --input - or specify a file.');
    let input = '';
    for await (const chunk of process.stdin) {
        input += chunk;
        if (input.length > 2 * 1024 * 1024) throw new Error('Input exceeds 2 MB.');
    }
    return input;
}
/** Asks a yes/no question on the terminal. Without a terminal, --yes is required. */
async function confirmed(prompt: string, yes: boolean | undefined): Promise<boolean> {
    if (yes) return true;
    if (!process.stdin.isTTY) throw new Error('This needs your confirmation in a terminal, or --yes.');
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    const answer = await new Promise<string>(resolve => rl.question(`${prompt} [y/N] `, resolve));
    rl.close();
    return /^y(es)?$/i.test(answer.trim());
}
async function hiddenQuestion(prompt: string): Promise<string> {
    if (!process.stdin.isTTY) throw new Error('Interactive login requires a terminal. Use --input - for piped JSON.');
    process.stderr.write(prompt);
    // Terminal input is not echoed. No passwords are placed in process arguments.
    const rl = readline.createInterface({ input: process.stdin, terminal: false });
    process.stdin.setRawMode(true);
    return new Promise((resolve, reject) => {
        let value = '';
        const finish = (): void => { process.stdin.setRawMode(false); process.stdin.removeListener('data', receive); rl.close(); process.stderr.write('\n'); };
        const receive = (chunk: Buffer): void => {
            for (const char of chunk.toString()) {
                if (char === '\u0003') { finish(); reject(new Error('Login cancelled.')); return; }
                if (char === '\r' || char === '\n') { finish(); resolve(value.trim()); return; }
                if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
                else value += char;
            }
        };
        process.stdin.on('data', receive);
    });
}
function output(value: unknown): void { process.stdout.write(`${JSON.stringify(value, null, 2)}\n`); }
function command<Args extends unknown[]>(action: (...args: Args) => Promise<void> | void) {
    return async (...args: Args): Promise<void> => {
        try { await action(...args); }
        catch (error) { output({ success: false, error: safeError(error) }); process.exitCode = 1; }
    };
}

export function setupAgentCommands(program: Command): void {
    hardenHttp();
    const security = program.command('security').description('Inspect and encrypt local storage; never publishes or exports keys');
    security.command('status').action(command(() => { output(securityStatus()); }));
    security.command('protect').description('Require the OS keyring, tighten permissions and encrypt existing local records without plaintext backups')
        .action(command(() => { output(protectStorage()); }));
    const templates = program.command('templates').description('Save reusable local recipes and create drafts with platform/account variants');
    templates.command('list').option('--query <text>').option('--limit <number>', 'Maximum results', '20')
        .action(command((options: { query?: string; limit: string }) => { output(new AgentTemplates().list({ query: options.query, limit: Number(options.limit) })); }));
    templates.command('get <templateId>').action(command((templateId: string) => { output({ template: new AgentTemplates().get(templateId) }); }));
    templates.command('save').requiredOption('--input <file>', 'Full template JSON including id, name and content; expectedRevision for updates, or - for stdin')
        .action(command(async (options: { input: string }) => { output({ template: new AgentTemplates().save(parseInput(await readInput(options.input))) }); }));
    templates.command('delete <templateId>').requiredOption('--revision <number>', 'Current template revision')
        .action(command((templateId: string, options: { revision: string }) => { output(new AgentTemplates().delete({ templateId, expectedRevision: Number(options.revision) })); }));
    templates.command('render <templateId>').requiredOption('--revision <number>', 'Current template revision').requiredOption('--input <file>', 'JSON {values, accountIds?}, or - for stdin')
        .description('Try literal variable substitution without saving or publishing')
        .action(command(async (templateId: string, options: { revision: string; input: string }) => {
            const input = parseInput(await readInput(options.input));
            const result = new AgentTemplates().render({ ...input, templateId, expectedRevision: Number(options.revision) });
            output(result); if (!result.valid) process.exitCode = 1;
        }));
    templates.command('use <templateId>').requiredOption('--revision <number>', 'Current template revision').requiredOption('--input <file>', 'JSON {values, accountIds?, title?}, or - for stdin')
        .description('Save an independent draft from a template; never publishes')
        .action(command(async (templateId: string, options: { revision: string; input: string }) => {
            const input = parseInput(await readInput(options.input));
            output(new AgentTemplates().createDraft({ ...input, templateId, expectedRevision: Number(options.revision) }));
        }));
    const drafts = program.command('drafts').description('Create, edit, preview and publish saved draft revisions');
    drafts.command('variants <draftId>').description('Read effective content for each selected account; does not publish')
        .action(command((draftId: string) => { output(new AgentDrafts().variants(draftId)); }));
    drafts.command('set-variant <draftId> <accountId>').requiredOption('--revision <number>', 'Current draft revision').requiredOption('--input <file>', 'JSON override {text?,media?,posts?}; null resets to base, or - for stdin')
        .action(command(async (draftId: string, accountId: string, options: { revision: string; input: string }) => {
            const variant = parseInput(await readInput(options.input));
            output({ draft: new AgentDrafts().setVariant({ draftId, accountId, expectedRevision: Number(options.revision), variant }) });
        }));
    drafts.command('create').option('--input <file>', 'Draft JSON {title?, content}, or - for stdin').option('--title <title>')
        .description('Save a local draft without publishing')
        .action(command(async (options: { input?: string; title?: string }) => {
            const input = options.input ? parseInput(await readInput(options.input)) : { content: {} };
            if (options.title !== undefined) input.title = options.title;
            output({ draft: new AgentDrafts().create(input) });
        }));
    drafts.command('get <draftId>').description('Read a draft and its current status/receipts').action(command((draftId: string) => { output({ draft: new AgentDrafts().get(draftId) }); }));
    drafts.command('list').option('--status <status>', 'Draft, Preview, Publishing, Published, Failed, NeedsReview or SavedRemotely').option('--limit <number>', 'Maximum results', '20')
        .action(command((options: { status?: string; limit: string }) => { output(new AgentDrafts().list({ status: options.status, limit: Number(options.limit) })); }));
    drafts.command('update <draftId>').requiredOption('--revision <number>', 'Current revision from drafts get').requiredOption('--input <file>', 'JSON {title?, patch?}, or - for stdin')
        .description('Edit content; increments revision and invalidates its preview')
        .action(command(async (draftId: string, options: { revision: string; input: string }) => {
            const input = parseInput(await readInput(options.input));
            output({ draft: new AgentDrafts().update({ ...input, draftId, expectedRevision: Number(options.revision) }) });
        }));
    drafts.command('preview <draftId>').requiredOption('--revision <number>', 'Current content revision')
        .description('Save a preview snapshot; never publishes')
        .action(command(async (draftId: string, options: { revision: string }) => {
            const draft = await new AgentDrafts().preview({ draftId, expectedRevision: Number(options.revision) });
            output({ draft }); if (draft.status !== 'Preview') process.exitCode = 1;
        }));
    drafts.command('publish <draftId>').requiredOption('--revision <number>', 'Previewed content revision').requiredOption('--preview-id <id>', 'Saved preview ID')
        .requiredOption('--request-id <id>', 'Stable ID for this authorized publication; preserve on retries')
        .description('Publish exactly the saved preview and return actual publication receipts')
        .action(command(async (draftId: string, options: { revision: string; previewId: string; requestId: string }) => {
            axios.defaults.timeout = 30000; axios.defaults.maxRedirects = 0;
            const result = await new AgentDrafts().publish({ draftId, expectedRevision: Number(options.revision), previewId: options.previewId, requestId: options.requestId });
            output(result); if (!['Published', 'SavedRemotely'].includes(result.draft.status)) process.exitCode = 1;
        }));
    drafts.command('schedule <draftId>').requiredOption('--revision <number>', 'Previewed content revision').requiredOption('--preview-id <id>', 'Saved preview ID')
        .requiredOption('--request-id <id>', 'Stable ID; reuse it on retries').requiredOption('--at <time>', 'ISO 8601 time with timezone, e.g. 2026-12-01T10:00:00+02:00')
        .description('Schedule a previewed draft through DotSuite, one post per platform')
        .action(command(async (draftId: string, options: { revision: string; previewId: string; requestId: string; at: string }) => {
            const result = await new AgentDrafts().schedule({ draftId, expectedRevision: Number(options.revision), previewId: options.previewId, requestId: options.requestId, scheduledAt: options.at });
            output(result); if (result.draft.status !== 'Scheduled') process.exitCode = 1;
        }));
    program.command('setup').description('Connect DotShare to Codex, Claude Code, Cursor or Antigravity and install its agent skill, or print a generic MCP client snippet')
        .option('--client <client>', 'codex, claude, cursor, antigravity or generic', 'codex')
        .option('--config <path>', 'Custom config path (Codex config.toml, Cursor mcp.json or Antigravity mcp_config.json)')
        .option('--media-root <paths...>', 'Explicit absolute image directories to allow')
        .option('--text-only', 'Disable local images in the client configuration')
        .option('--dry-run', 'Verify the server and preview configuration without writing it')
        .option('--replace', 'Replace a conflicting dotshare entry or agent skill; preserve all other MCP servers')
        .option('--skills-dir <path>', 'Install the agent skill in this skills directory instead, for any agent that reads SKILL.md skills (e.g. ~/.agents/skills)')
        .option('--no-skill', "Don't install the DotShare agent skill")
        .option('--json', 'Machine-readable output')
        .action(command(async (options: SetupOptions & { json?: boolean }) => {
            const result = await runSetup(options);
            if (options.json) { output(result); return; }
            process.stdout.write(`DotShare setup\n${result.dryRun ? 'Configuration preview; no settings written.' : result.changed ? 'Client configuration updated.' : 'Client configuration is already up to date.'}\nMCP verified: ${result.tools} tools.\n`);
            if (result.configPath) process.stdout.write(`Config: ${result.configPath}\n`);
            if (result.backupPath) process.stdout.write(`Backup: ${result.backupPath}\n`);
            if (result.skill) process.stdout.write(`Skill: ${result.skill.message}${result.skill.backupPath ? ` (backup: ${result.skill.backupPath})` : ''}\n`);
            process.stdout.write(result.mediaRoots.length ? `Images: ${result.mediaRoots.join(', ')}\n` : 'Images: disabled (text-only).\n');
            if (result.dryRun) process.stdout.write(`\n${result.snippet}\n`);
            process.stdout.write(`\nNext steps:\n${result.nextSteps.map(step => `- ${step}`).join('\n')}\n`);
            // For a person at a terminal, not for scripts or agents that read this output.
            if (process.stdout.isTTY && !result.dryRun) process.stdout.write('\nIf DotShare helps you, a star helps others find it: https://github.com/kareem2099/DotShare\n');
        }));
    program.command('doctor').description('Diagnose local setup and MCP connectivity without publishing')
        .option('--client <client>', 'codex, claude, cursor, antigravity or generic (default: the agent DotShare is set up for, else codex)')
        .option('--config <path>', 'Custom config path (Codex config.toml, Cursor mcp.json or Antigravity mcp_config.json)')
        .option('--skills-dir <path>', 'Check the agent skill in this skills directory')
        .option('--check-accounts', 'Read credentials and check platform identities; never publishes')
        .option('--account <id>', 'Check one account (implies --check-accounts)')
        .option('--skip-mcp', 'Skip the subprocess handshake; connectivity remains unverified')
        .option('--json', 'Machine-readable output')
        .action(command(async (options: DoctorOptions & { json?: boolean }) => {
            const result = await runDoctor(options);
            if (options.json) output(result); else process.stdout.write(formatDoctor(result));
            if (!result.success) process.exitCode = 1;
        }));
    program.command('mcp').description('Start the DotShare MCP server over stdio').action(async () => { await startAgentServer(); });
    const accounts = program.command('accounts').description('Manage local agent accounts (credentials stay in the OS keyring)');
    accounts.command('list').action(command(() => { output({ accounts: new AccountStore().list() }); }));
    accounts.command('add [id]').option('--platform <platform>').option('--name <name>').option('--input <file>', 'Read account JSON from a file or - for stdin')
        .description('Connect a local account using hidden terminal prompts or JSON stdin')
        .action(command(async (id: string | undefined, options: { input?: string; platform?: string; name?: string }) => {
            const store = new AccountStore();
            if (options.input) { output({ account: store.add(parseInput(await readInput(options.input, true))) }); return; }
            const accountId = accountIdSchema.parse(id);
            const platform = platformSchema.parse(options.platform);
            if (platform === 'youtube') throw new Error(`YouTube signs in in the browser: accounts connect ${accountId} --platform youtube`);
            const credentials: Record<string, string> = {};
            for (const field of CREDENTIAL_FIELDS[platform]) credentials[field] = await hiddenQuestion(`${field}: `);
            output({ account: store.add({ id: accountId, name: options.name || accountId, platform, credentials }) });
        }));
    accounts.command('connect <id>').requiredOption('--platform <platform>', 'linkedin, x or youtube')
        .option('--name <name>', 'Display name (defaults to the ID, or the existing name)')
        .option('--google-client <file>', 'YouTube: the client file of your own Google Cloud project')
        .option('--playlists', 'YouTube: also allow DotShare to list your playlists and add videos to them')
        .option('--no-playlists', 'YouTube: connect again without the playlist permission')
        .option('--no-open', 'Print the sign-in link without opening a browser')
        .option('--timeout <seconds>', 'How long to wait for the browser sign-in', '300')
        .description('Sign in to LinkedIn, X or YouTube in your browser; no token to copy. X and YouTube sign-ins refresh automatically')
        .action(command(async (id: string, options: { platform: string; name?: string; open: boolean; timeout: string; googleClient?: string; playlists?: boolean }) => {
            const timeout = Number(options.timeout);
            if (!Number.isInteger(timeout) || timeout < 30 || timeout > 1800) throw new Error('timeout must be between 30 and 1800 seconds.');
            if (options.googleClient && options.platform !== 'youtube') throw new Error('--google-client is only for YouTube.');
            if (options.playlists !== undefined && options.platform !== 'youtube') throw new Error('--playlists is only for YouTube.');
            const result = await connectAccount(new AccountStore(), {
                ...(options.googleClient && { googleClient: parseGoogleClient(await readInput(options.googleClient)) }),
                id, platform: options.platform, name: options.name, open: options.open, playlists: options.playlists, timeoutMs: timeout * 1000,
                announce: url => process.stderr.write(`${options.platform === 'youtube' ? 'By connecting, you agree to YouTube\'s Terms of Service (https://www.youtube.com/t/terms) and DotShare\'s privacy policy (https://dotsuite.dev/en/dotshare/privacy).\n\n' : ''}Sign in to continue${options.open ? ' (opening your browser)' : ''}:\n${url}\n\nWaiting for the browser... (Ctrl+C to cancel)\n`),
            });
            output({ success: true, ...result });
        }));
    accounts.command('playlists <id>').description('List the playlists of a connected YouTube channel; read-only')
        .action(command(async (id: string) => { output({ playlists: await accountPlaylists(new AccountStore(), id) }); }));
    accounts.command('footer <id> [text]').description('Text added to the end of every post from this account, e.g. hashtags or a signature line')
        .option('--clear', 'Remove the saved footer')
        .action(command((id: string, text: string | undefined, options: { clear?: boolean }) => {
            if (options.clear ? text !== undefined : text === undefined) throw new Error('Give the footer text, or --clear to remove it.');
            output({ account: new AccountStore().setFooter(id, options.clear ? undefined : text) });
        }));
    accounts.command('remove <id>').action(command(async (id: string) => {
        const store = new AccountStore();
        let youtube: string | undefined;
        // An account whose credentials are already gone can still be removed.
        try { if (store.list().find(account => account.id === id)?.platform === 'youtube') youtube = store.credentials(id).refreshToken; } catch { /* Nothing to end. */ }
        store.remove(id);
        // Removing the account here also ends its Google sign-in.
        const ended = !youtube || await revokeYouTubeToken(youtube);
        output({ success: true, ...(!ended && { note: 'Google could not be told. You can also remove DotShare at https://myaccount.google.com/connections.' }) });
    }));
    program.command('preview').requiredOption('--input <file>', 'Post JSON file or - for stdin').action(command(async (options: { input: string }) => {
        const preview = await new AgentPublisher().planner.preview(parseInput(await readInput(options.input)));
        output(preview); if (!preview.valid) process.exitCode = 1;
    }));
    program.command('publish').requiredOption('--input <file>', 'Post JSON including a stable requestId, or - for stdin').action(command(async (options: { input: string }) => {
        axios.defaults.timeout = 30000; axios.defaults.maxRedirects = 0;
        const result = await new AgentPublisher().publish(parseInput(await readInput(options.input)));
        output(result); if (result.operation.status !== 'completed') process.exitCode = 1;
    }));
    program.command('stats').option('--request-id <id>', 'Published operation').option('--draft <draftId>', 'Published draft')
        .description('Show likes, reposts, replies and views for something DotShare published; read-only')
        .action(command(async (options: { requestId?: string; draft?: string }) => {
            const store = new AccountStore();
            const drafts = new AgentDrafts(new AgentPublisher(store));
            output(await new AgentStats(store, undefined, id => drafts.get(id).publication?.requestId).get({ requestId: options.requestId, draftId: options.draft }));
        }));
    program.command('operation <requestId>').action(command((requestId: string) => {
        const operation = new AgentPublisher().journal.get(requestId);
        if (!operation) throw new Error('Operation not found.');
        output({ operation });
    }));
    program.command('history').option('--limit <number>', 'Number of operations', '20').action(command((options: { limit: string }) => {
        const limit = Number(options.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('limit must be between 1 and 100.');
        output({ operations: new AgentPublisher().journal.list(limit) });
    }));
    const cloud = program.command('cloud').description('Use the accounts already connected to the DotSuite cloud dashboard');
    cloud.command('login').option('--input <file>', 'Token JSON {"token":"..."} file or - for stdin').action(command(async (options: { input?: string }) => {
        const token = options.input ? parseInput(await readInput(options.input, true)).token : await hiddenQuestion('DotSuite token: ');
        if (typeof token !== 'string') throw new Error('Expected a token string.');
        new AccountStore().setCloudToken(token); output({ success: true });
    }));
    cloud.command('connections').action(command(async () => { output({ platforms: await new AgentCloud(new AccountStore()).connections() }); }));
    cloud.command('status').description('Show each DotSuite connection: account, where it came from, last check and last result')
        .action(command(async () => { output({ connections: await new AgentCloud(new AccountStore()).connectionStatus() }); }));
    cloud.command('sync <accountId>').description('Send a local account\'s credential to DotSuite for cloud scheduling, after DotSuite checks it with the platform')
        .option('--replace-account', 'Allow a credential for a different account than the one DotSuite has')
        .option('--yes', 'Don\'t ask for confirmation')
        .action(command(async (accountId: string, options: { replaceAccount?: boolean; yes?: boolean }) => {
            const store = new AccountStore();
            const account = store.get(accountIdSchema.parse(accountId));
            const prompt = `Send the ${account.platform} credential of "${account.id}" to DotSuite? DotSuite signs in with it to check it, then stores it encrypted for scheduled posts.`;
            if (!await confirmed(prompt, options.yes)) { output({ success: false, message: 'Nothing was sent.' }); process.exitCode = 1; return; }
            const result = await new AgentCloud(store).syncCredential(account.id, { replaceAccount: options.replaceAccount });
            output({ success: true, ...result, message: result.changed ? `DotSuite checked and saved it: ${result.platform} as ${result.account.name}.` : `DotSuite already has this credential for ${result.account.name}; nothing changed.` });
        }));
    cloud.command('remove <platform>').description('Delete DotSuite\'s stored credential for a platform')
        .option('--yes', 'Don\'t ask for confirmation')
        .action(command(async (platformName: string, options: { yes?: boolean }) => {
            const platform = platformSchema.parse(platformName);
            if (!await confirmed(`Delete DotSuite's ${platform} credential? Scheduled ${platform} posts will fail until you connect it again.`, options.yes)) {
                output({ success: false, message: 'Nothing was deleted.' }); process.exitCode = 1; return;
            }
            await new AgentCloud(new AccountStore()).removeCredential(platform);
            output({ success: true, message: `DotSuite's ${platform} credential was deleted.` });
        }));
    cloud.command('schedule').requiredOption('--input <file>', 'Schedule JSON file or - for stdin').action(command(async (options: { input: string }) => {
        const result = await new AgentCloud(new AccountStore()).schedule(parseInput(await readInput(options.input)));
        output(result); if (result.operation.status !== 'completed') process.exitCode = 1;
    }));
    cloud.command('list').action(command(async () => { output({ posts: await new AgentCloud(new AccountStore()).list() }); }));
    cloud.command('cancel <postId>').requiredOption('--request-id <id>').action(command(async (postId: string, options: { requestId: string }) => {
        const result = await new AgentCloud(new AccountStore()).cancel(options.requestId, postId);
        output(result); if (result.operation.status !== 'completed') process.exitCode = 1;
    }));
}
