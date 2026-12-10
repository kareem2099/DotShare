import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { AccountStore, Account, defaultAgentHome } from './accounts';
import { AgentCloud, CloudConnection, SYNCABLE } from './cloud';
import { loadKeyringBinding } from '../cli/credential-store';
import { checkAccount, CheckAccount, AccountCheck } from './account-check';
import { ProbeMcp, probeMcp } from './mcp-probe';
import { skillDirectory, skillSource, skillStatus } from './skill';
import { SetupClient, SETUP_CLIENTS, JSON_CLIENTS, Installation, installation, configPath, jsonConfigPath, readClientConfig, readJsonClientConfig, mediaRoots, object, sameServer, supportedNode, launchEnvironment, configTimeout, forwardedVariables } from './setup';

export interface Diagnostic { id: string; status: 'pass' | 'warn' | 'fail'; message: string; fix?: string; }
export interface DoctorOptions { client?: SetupClient; config?: string; checkAccounts?: boolean; account?: string; skipMcp?: boolean; skillsDir?: string; }
export interface DoctorContext {
    installation?: Installation; accounts?: AccountStore; environment?: Record<string, string | undefined>; userHome?: string;
    probe?: ProbeMcp; checkAccount?: CheckAccount; keyringBinding?: () => unknown;
    /** DotSuite connection status; null when the user hasn't signed in to DotSuite. */
    cloudStatus?: (store: AccountStore) => Promise<CloudConnection[] | null>;
}
export interface DoctorResult {
    success: boolean; mcpReady: boolean | null; client: SetupClient; checks: Diagnostic[];
    accounts: AccountCheck[]; accountChecksPerformed: boolean; notes: string[];
}

/**
 * Without --client, checks the agent DotShare was set up for: Codex when it has a config,
 * otherwise the first of Claude Code, Cursor and Antigravity whose config has a dotshare entry.
 */
export function detectClient(environment: Record<string, string | undefined>, home: string): SetupClient {
    if (fs.existsSync(configPath(undefined, environment))) return 'codex';
    const candidates: [SetupClient, string][] = [['claude', path.join(home, '.claude.json')], ['cursor', path.join(home, '.cursor', 'mcp.json')], ['antigravity', path.join(home, '.gemini', 'config', 'mcp_config.json')]];
    for (const [client, file] of candidates) {
        try { if (fs.existsSync(file) && fs.statSync(file).size <= 16 * 1024 * 1024 && object(object(JSON.parse(fs.readFileSync(file, 'utf8')))?.mcpServers)?.dotshare) return client; }
        catch { /* An unreadable file is reported by the client's own check. */ }
    }
    return 'codex';
}

export async function runDoctor(options: DoctorOptions = {}, context: DoctorContext = {}): Promise<DoctorResult> {
    const client = options.client || (options.config ? 'codex' : detectClient(context.environment || process.env, context.userHome || os.homedir()));
    if (!SETUP_CLIENTS.includes(client)) throw new Error(`client must be one of: ${SETUP_CLIENTS.join(', ')}.`);
    if ((client === 'generic' || client === 'claude') && options.config) throw new Error('--config is only used with --client codex, cursor or antigravity.');
    const current = context.installation || installation();
    const environment = context.environment || process.env;
    const checks: Diagnostic[] = [];
    const add = (id: string, status: Diagnostic['status'], message: string, fix?: string): void => { checks.push({ id, status, message, ...(fix && { fix }) }); };
    add('node', supportedNode() ? 'pass' : 'fail', `Node ${process.versions.node}; DotShare requires 22.12+.`, supportedNode() ? undefined : 'Install Node.js 22.12 or newer, then run setup again.');
    const launcher = fs.existsSync(current.server) && fs.statSync(current.server).isFile();
    add('launcher', launcher ? 'pass' : 'fail', launcher ? 'DotShare MCP launcher is present.' : 'DotShare MCP launcher is missing.', launcher ? undefined : 'Reinstall DotShare or restore bin/dotshare-mcp.js in this source checkout.');
    const bundle = path.join(current.root, 'out/agent/server.js');
    const compiled = fs.existsSync(bundle);
    add('bundle', compiled ? 'pass' : 'fail', compiled ? 'Compiled MCP server is present.' : 'Compiled MCP server is missing.', compiled ? undefined : 'From a source checkout run npm run compile; for an installed CLI, reinstall its package.');
    try { (context.keyringBinding || loadKeyringBinding)(); add('keyring-binding', 'pass', 'Native keyring binding loads. Secret access is checked only with --check-accounts.'); }
    catch { add('keyring-binding', 'fail', 'Native keyring binding could not load.', 'Reinstall dependencies for this OS/architecture using a supported Node version.'); }
    let extra: Record<string, unknown> = {};
    let configReady = client === 'generic' || client === 'claude';
    if (client === 'codex') {
        try {
            const config = readClientConfig(configPath(options.config, environment));
            if (!config.entry) add('client-config', 'fail', 'Codex has no dotshare MCP entry.', 'Run dotshare-agent setup, then restart/reconnect Codex.');
            else if (!sameServer(config.entry, current)) add('client-config', 'fail', 'Codex points at another DotShare installation or transport.', 'Use doctor from that installation, or run setup --replace to select this installation.');
            else if (config.entry.enabled === false) add('client-config', 'fail', 'DotShare is disabled in Codex.', 'Run dotshare-agent setup to enable it, then reconnect Codex.');
            else {
                configTimeout(config.entry.startup_timeout_sec, 20);
                configTimeout(config.entry.tool_timeout_sec, 600);
                forwardedVariables(config.entry.env_vars);
                if (config.entry.enabled !== undefined && typeof config.entry.enabled !== 'boolean') throw new Error();
                extra = object(config.entry.env) || {};
                if (config.entry.env !== undefined && !object(config.entry.env)) throw new Error();
                if (config.entry.command !== current.node) add('client-config', 'fail', 'Codex uses a different Node command from this verified runtime.', 'Run setup using the Node runtime you want Codex to use.');
                else { configReady = true; add('client-config', 'pass', 'Codex points to this DotShare installation. Restart/reconnect is still required after configuration changes.'); }
                if (Array.isArray(config.entry.enabled_tools) || Array.isArray(config.entry.disabled_tools)) {
                    add('tool-policy', 'warn', 'Client tool allow/deny lists are configured; some DotShare tools may be intentionally hidden.', 'Review tool policy if a publishing or preview tool is missing.');
                }
            }
        } catch { add('client-config', 'fail', 'Codex configuration is unreadable or invalid. Its contents were not displayed.', 'Repair config.toml and run setup again.'); }
    } else if (JSON_CLIENTS.includes(client)) {
        const name = CLIENT_NAMES[client];
        const file = jsonConfigPath(client, options.config);
        try {
            const config = readJsonClientConfig(file);
            if (!config.entry) add('client-config', 'fail', `${name} has no dotshare MCP entry.`, `Run dotshare-agent setup --client ${client}, then reload ${name}.`);
            else if (!sameServer(config.entry, current)) add('client-config', 'fail', `${name} points at another DotShare installation.`, `Run setup --client ${client} --replace to select this installation.`);
            else if (config.entry.command !== current.node) add('client-config', 'fail', `${name} uses a different Node command from this verified runtime.`, `Run setup --client ${client} using the Node runtime you want ${name} to use.`);
            else if (config.entry.disabled === true) add('client-config', 'fail', `DotShare is disabled in ${name}.`, `Enable it in ${name}'s MCP settings, or run setup --client ${client} again.`);
            else {
                extra = object(config.entry.env) || {};
                if (config.entry.env !== undefined && !object(config.entry.env)) throw new Error();
                configReady = true; add('client-config', 'pass', `${name} points to this DotShare installation. Reload ${name} after configuration changes.`);
            }
        } catch { add('client-config', 'fail', `${name} configuration is unreadable or invalid. Its contents were not displayed.`, `Repair ${file} and run setup --client ${client} again.`); }
    } else if (client === 'claude') add('client-config', 'warn', 'Claude Code configuration is not inspected. Check it with: claude mcp get dotshare');
    else add('client-config', 'warn', 'Generic MCP client configuration is not inspected. This checks the standalone server only.');
    checkSkill(client, current, environment, context.userHome, options.skillsDir, add);
    let effective: Record<string, string> = {};
    try { effective = launchEnvironment(environment, extra); }
    catch { add('environment', 'fail', 'A configured MCP environment value is not a string.', 'Repair the DotShare env table in the client configuration.'); }
    const roots = (effective.DOTSHARE_MEDIA_ROOTS || '').split(path.delimiter).filter(Boolean);
    // Claude Code and generic clients keep their env in a configuration doctor doesn't read,
    // so an empty value here says nothing about the images that client allows.
    if (!roots.length && (client === 'claude' || client === 'generic')) {
        add('media-roots', 'warn', client === 'claude'
            ? 'Image directories in the Claude Code configuration are not inspected.'
            : 'Image directories in the MCP client configuration are not inspected.',
        client === 'claude'
            ? 'Check DOTSHARE_MEDIA_ROOTS with: claude mcp get dotshare'
            : 'Set DOTSHARE_MEDIA_ROOTS in the client configuration to allow specific image directories.');
    } else {
        try {
            const validated = mediaRoots(roots);
            add('media-roots', validated.length ? 'pass' : 'warn', validated.length ? `${validated.length} allowed image director${validated.length === 1 ? 'y' : 'ies'} verified.` : 'Local images are disabled; text-only posts can work.', validated.length ? undefined : 'Enable a specific directory with setup --media-root /absolute/image/directory.');
        } catch { add('media-roots', 'warn', 'DOTSHARE_MEDIA_ROOTS contains a missing, unreadable, or invalid directory. Local images are disabled.', 'Run setup --media-root /absolute/image/directory with an existing directory.'); }
    }
    const store = context.accounts || new AccountStore(path.resolve(effective.DOTSHARE_HOME || defaultAgentHome()));
    let localAccounts: ReturnType<AccountStore['list']>;
    try {
        localAccounts = store.list();
        if (options.account) {
            const requested = store.get(options.account); localAccounts = [requested];
        }
        add('accounts', localAccounts.length ? 'pass' : 'warn', localAccounts.length ? `${localAccounts.length} local account${localAccounts.length === 1 ? '' : 's'} configured.` : 'No local publishing accounts are configured.', localAccounts.length ? undefined : 'Connect one in your terminal: dotshare-agent accounts add <id> --platform <platform>');
    } catch { localAccounts = []; add('accounts', 'fail', 'Account metadata is unreadable, invalid, or the requested account ID is missing.', 'Check accounts list and the account metadata file. No credential values were displayed.'); }
    let handshake = false;
    if (options.skipMcp) add('mcp', 'warn', 'MCP handshake skipped; connectivity has not been verified.');
    else if (supportedNode() && launcher && compiled && !checks.some(check => check.id === 'environment' && check.status === 'fail')) {
        const result = await (context.probe || probeMcp)({ command: current.node, args: [current.server], cwd: current.root, env: effective });
        handshake = result.success;
        add('mcp', result.success ? 'pass' : 'fail', result.message, result.success ? undefined : 'Build/reinstall DotShare and check that this environment permits child processes.');
    } else add('mcp', 'fail', 'Cannot test MCP until the runtime, launcher, bundle and environment checks pass.');
    const accountChecksPerformed = Boolean(options.checkAccounts || options.account);
    add('credential-policy', 'pass', process.platform === 'linux' ? 'Secret Service is required; automatic Linux kernel-keyring fallback is disabled.' : 'Native OS credential storage is required; no file fallback.');
    try {
        const storage = store.files.status();
        add('encrypted-storage', storage.plaintext || storage.unreadable ? 'fail' : storage.initialized ? 'pass' : 'warn',
            `${storage.encrypted} encrypted records; ${storage.plaintext} legacy plaintext; ${storage.unreadable} unreadable. Key access ${accountChecksPerformed && storage.initialized ? 'checked separately' : 'not checked'}.`,
            storage.plaintext ? 'Run dotshare-agent security protect, then restart all MCP clients/VS Code windows.' : storage.unreadable ? 'Inspect/restore the local records before publishing again.' : !storage.initialized ? 'The first saved record requires the OS keyring. Run security protect to initialize explicitly.' : undefined);
        if (accountChecksPerformed && storage.initialized) {
            try { store.files.verifyKey(); add('vault-key', 'pass', 'The matching encryption key is accessible in the required OS credential store.'); }
            catch { add('vault-key', 'fail', 'The encryption key is unavailable. No replacement key was created.', 'Unlock the OS store or restore its original key; do not delete security.json.'); }
        }
    } catch { add('encrypted-storage', 'fail', 'Storage directories or permissions are unsafe or unreadable.', 'Inspect ownership/symlinks, then run security protect.'); }
    const accounts: AccountCheck[] = [];
    if (accountChecksPerformed) {
        for (const account of localAccounts) accounts.push(await (context.checkAccount || checkAccount)(store, account));
    } else if (localAccounts.length) add('account-access', 'warn', 'Credentials and platform identities have not been checked.', 'Run doctor --check-accounts (reads the keyring and contacts platform identity endpoints; never publishes).');
    if (options.checkAccounts && !options.account) await checkCloud(store, localAccounts, context.cloudStatus || defaultCloudStatus, add);
    return {
        success: !checks.some(check => check.status === 'fail') && !accounts.some(account => account.status === 'fail'),
        mcpReady: options.skipMcp ? null : handshake && configReady,
        client, checks, accounts, accountChecksPerformed,
        notes: ['Doctor never publishes, uploads, schedules, syncs credentials or changes client settings. With --check-accounts, an X sign-in about to expire is refreshed and DotSuite\'s connections are read.',
            'Passing identity checks does not prove posting permissions, encrypted-at-rest storage, or that the running MCP client has reloaded its configuration.'],
    };
}

async function defaultCloudStatus(store: AccountStore): Promise<CloudConnection[] | null> {
    try { store.cloudToken(); } catch { return null; }
    return new AgentCloud(store).connectionStatus();
}

/** Reads DotSuite's connections and warns about any whose last scheduled post failed. */
async function checkCloud(store: AccountStore, localAccounts: Account[], status: (store: AccountStore) => Promise<CloudConnection[] | null>,
    add: (id: string, status: Diagnostic['status'], message: string, fix?: string) => void): Promise<void> {
    let connections: CloudConnection[] | null;
    try { connections = await status(store); }
    catch { add('cloud', 'warn', 'Could not read DotSuite connections.', 'Check the network, or sign in again: dotshare-agent cloud login'); return; }
    if (!connections) return;
    if (!connections.length) { add('cloud', 'pass', 'Signed in to DotSuite; no platforms connected for scheduling.'); return; }
    const failing = connections.filter(c => c.last_result === 'failed');
    if (!failing.length) {
        add('cloud', 'pass', `${connections.length} DotSuite connection${connections.length === 1 ? '' : 's'}; none failed on its last scheduled post.`);
        return;
    }
    for (const c of failing) {
        const local = localAccounts.find(a => a.platform === c.platform && (SYNCABLE as readonly string[]).includes(a.platform));
        const fix = c.platform === 'x' || (c.platform === 'linkedin' && c.kind === 'oauth') ? 'Reconnect it with Connect on dotsuite.dev.'
            : local ? `Update the credential if needed, then run: dotshare-agent cloud sync ${local.id}`
                : `Save the ${c.platform} account in DotShare (VS Code or dotshare-agent accounts add), then sync it with dotshare-agent cloud sync <account>.`;
        add(`cloud-${c.platform}`, 'warn', `DotSuite's ${c.platform}${c.account ? ` (${c.account})` : ''} failed on its last scheduled post${c.last_error ? `: ${c.last_error}` : '.'}`, fix);
    }
}

export function formatDoctor(report: DoctorResult): string {
    const lines = ['DotShare doctor', ...report.checks.map(check => `${check.status.toUpperCase()} ${check.id}: ${check.message}${check.fix ? `\n  Fix: ${check.fix}` : ''}`)];
    for (const account of report.accounts) lines.push(`${account.status.toUpperCase()} account ${account.id} (${account.platform})${account.identity ? `: ${account.identity}` : ''}: ${account.message}${account.fix ? `\n  Fix: ${account.fix}` : ''}`);
    lines.push(`MCP ready: ${report.mcpReady === null ? 'not tested' : report.mcpReady ? 'yes' : 'no'}`, ...report.notes);
    return `${lines.join('\n')}\n`;
}

const CLIENT_NAMES: Record<SetupClient, string> = { codex: 'Codex', claude: 'Claude Code', cursor: 'Cursor', antigravity: 'Antigravity', generic: 'your agent' };

/** Is the agent skill installed where this client loads skills, and is it this version's? */
function checkSkill(client: SetupClient, current: Installation, environment: Record<string, string | undefined>, userHome: string | undefined, skillsDir: string | undefined,
    add: (id: string, status: Diagnostic['status'], message: string, fix?: string) => void): void {
    const source = skillSource(current);
    const directory = skillDirectory(client, environment, userHome, skillsDir);
    if (!source || !directory) return;
    const name = CLIENT_NAMES[client];
    const setup = `dotshare-agent setup${client === 'codex' ? '' : ` --client ${client}`}${skillsDir ? ` --skills-dir ${skillsDir}` : ''}`;
    const { file, state } = skillStatus(source, directory);
    if (state === 'current') add('skill', 'pass', `The DotShare agent skill is installed for ${name} and up to date.`);
    else if (state === 'missing') add('skill', 'warn', `The DotShare agent skill isn't installed for ${name}, so agents don't learn the draft → preview → approval workflow.`, `Run ${setup}, then start a new ${name} session.`);
    else if (state === 'outdated') add('skill', 'warn', `The DotShare agent skill for ${name} is from another DotShare version.`, `Run ${setup} to update it, then start a new ${name} session.`);
    else if (state === 'foreign') add('skill', 'warn', `Another skill named "dotshare" is installed at ${file}.`, `Run ${setup} --replace to replace it (a backup is kept).`);
    else if (state === 'linked') add('skill', 'warn', `The DotShare agent skill at ${file} is a symlink to a different version.`, 'Point the link at this installation\'s skills/dotshare, or remove it and run setup again.');
    else add('skill', 'warn', `The DotShare agent skill at ${file} is unreadable.`, 'Check its permissions, or remove it and run setup again.');
}
