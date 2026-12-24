import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

import * as vscode from 'vscode';

import {
  addRemote,
  buildRepositoryHomeUrl,
  fetchRemote,
  getRemotes,
  parseCustomRemoteHostingProviders,
  readGitConfig,
  removeRemote,
  renameRemote,
  resolveHostedRepository,
  setRemoteFetchUrl,
  setRemotePushUrl,
  type CustomRemoteHostingProvider,
} from '../git';
import { BranchTreeItem } from '../treeProvider';
import type { RemoteConfigInfo } from '../branchModel';
import type { CommandContext } from './shared';

const REMOTE_HOSTING_CUSTOM_PROVIDERS_SETTING = 'remoteHosting.customProviders';
const REMOVE_REMOTE_ACTION = 'Remove Remote';
const REMOTE_URL_PLACEHOLDER = 'https://github.com/example/repo.git or git@example.com:team/repo.git';
const REMOTE_SECTIONS_TO_REFRESH = ['local', 'remote', 'remotes'] as const;

export function registerRemoteCommands(
  context: vscode.ExtensionContext,
  commandContext: CommandContext
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('gitBranchesPanel.addRemote', async (item?: BranchTreeItem) => {
      await handleAddRemote(item, commandContext);
    }),
    vscode.commands.registerCommand('gitBranchesPanel.fetchRemote', async (item: BranchTreeItem) => {
      await handleFetchRemote(item, commandContext, false);
    }),
    vscode.commands.registerCommand('gitBranchesPanel.fetchRemotePrune', async (item: BranchTreeItem) => {
      await handleFetchRemote(item, commandContext, true);
    }),
    vscode.commands.registerCommand('gitBranchesPanel.copyRemoteFetchUrl', async (item: BranchTreeItem) => {
      await handleCopyRemoteFetchUrl(item);
    }),
    vscode.commands.registerCommand('gitBranchesPanel.copyRemotePushUrl', async (item: BranchTreeItem) => {
      await handleCopyRemotePushUrl(item);
    }),
    vscode.commands.registerCommand('gitBranchesPanel.openRemoteHomepage', async (item: BranchTreeItem) => {
      await handleOpenRemoteHomepage(item);
    }),
    vscode.commands.registerCommand('gitBranchesPanel.renameRemote', async (item: BranchTreeItem) => {
      await handleRenameRemote(item, commandContext);
    }),
    vscode.commands.registerCommand('gitBranchesPanel.setRemoteFetchUrl', async (item: BranchTreeItem) => {
      await handleSetRemoteFetchUrl(item, commandContext);
    }),
    vscode.commands.registerCommand('gitBranchesPanel.setRemotePushUrl', async (item: BranchTreeItem) => {
      await handleSetRemotePushUrl(item, commandContext);
    }),
    vscode.commands.registerCommand('gitBranchesPanel.removeRemote', async (item: BranchTreeItem) => {
      await handleRemoveRemote(item, commandContext);
    })
  );
}

async function handleAddRemote(
  item: BranchTreeItem | undefined,
  commandContext: CommandContext
): Promise<void> {
  const repoRoot = item?.repoRoot ?? (await commandContext.requireRepoRoot());
  if (!repoRoot) {
    return;
  }

  await promptAndAddRemote(repoRoot, commandContext);
}

export interface PromptAndAddRemoteOptions {
  suppressSuccessMessage?: boolean;
}

export async function promptAndAddRemote(
  repoRoot: string,
  commandContext: CommandContext,
  options: PromptAndAddRemoteOptions = {}
): Promise<boolean> {
  const existingRemoteNames = new Set(await getRemotes(repoRoot));
  const remoteNameInput = await vscode.window.showInputBox({
    prompt: 'Enter a name for the new remote',
    placeHolder: 'origin or upstream',
    value: resolveSuggestedRemoteName(existingRemoteNames),
    validateInput: (value) => validateRemoteNameInput(value, undefined, existingRemoteNames),
  });
  if (!remoteNameInput) {
    return false;
  }

  const remoteName = remoteNameInput.trim();
  const fetchUrlInput = await vscode.window.showInputBox({
    prompt: `Enter the fetch URL or path for remote '${remoteName}'`,
    placeHolder: REMOTE_URL_PLACEHOLDER,
    value: await resolveSuggestedRemoteUrl(repoRoot, existingRemoteNames.size === 0),
    validateInput: (value) => validateRemoteUrlInput(value),
  });
  if (fetchUrlInput === undefined) {
    return false;
  }

  const fetchUrl = fetchUrlInput.trim();
  const pushUrlInput = await vscode.window.showInputBox({
    prompt: `Enter an optional separate push URL for remote '${remoteName}'`,
    placeHolder: 'Leave blank to reuse the fetch URL',
    validateInput: (value) => validateRemoteUrlInput(value, { allowBlank: true }),
  });
  if (pushUrlInput === undefined) {
    return false;
  }

  const pushUrl = pushUrlInput.trim();

  try {
    await addRemote(repoRoot, remoteName, fetchUrl);
    if (pushUrl && pushUrl !== fetchUrl) {
      await setRemotePushUrl(repoRoot, remoteName, pushUrl);
    }

    const refreshOptions = {
      sections: [...REMOTE_SECTIONS_TO_REFRESH],
      repoRoots: [repoRoot],
      fetchRemoteState: false,
    };

    if (options.suppressSuccessMessage) {
      await commandContext.refresh(refreshOptions);
    } else {
      await commandContext.showSuccessAndRefresh(
        pushUrl && pushUrl !== fetchUrl
          ? `Added remote '${remoteName}' with separate fetch and push URLs.`
          : `Added remote '${remoteName}'.`,
        refreshOptions
      );
    }
    return true;
  } catch (error) {
    commandContext.showCommandError(`Failed to add remote '${remoteName}'`, error);
    return false;
  }
}

async function handleFetchRemote(
  item: BranchTreeItem,
  commandContext: CommandContext,
  prune: boolean
): Promise<void> {
  if (!isRemoteConfigItem(item)) {
    return;
  }

  try {
    await fetchRemote(item.repoRoot, item.remoteInfo.name, { prune });
    await commandContext.showSuccessAndRefresh(
      prune
        ? `Fetched remote '${item.remoteInfo.name}' and pruned deleted refs.`
        : `Fetched remote '${item.remoteInfo.name}'.`,
      {
        sections: [...REMOTE_SECTIONS_TO_REFRESH],
        repoRoots: [item.repoRoot],
        fetchRemoteState: false,
      }
    );
  } catch (error) {
    commandContext.showCommandError(
      prune
        ? `Failed to fetch and prune remote '${item.remoteInfo.name}'`
        : `Failed to fetch remote '${item.remoteInfo.name}'`,
      error
    );
  }
}

async function handleCopyRemoteFetchUrl(item: BranchTreeItem): Promise<void> {
  if (!isRemoteConfigItem(item)) {
    return;
  }

  await vscode.env.clipboard.writeText(item.remoteInfo.fetchUrl);
  vscode.window.showInformationMessage(
    `Copied fetch URL for remote '${item.remoteInfo.name}' to the clipboard.`
  );
}

async function handleCopyRemotePushUrl(item: BranchTreeItem): Promise<void> {
  if (!isRemoteConfigItem(item)) {
    return;
  }

  await vscode.env.clipboard.writeText(item.remoteInfo.pushUrl);
  vscode.window.showInformationMessage(
    `Copied push URL for remote '${item.remoteInfo.name}' to the clipboard.`
  );
}

async function handleOpenRemoteHomepage(item: BranchTreeItem): Promise<void> {
  if (!isRemoteConfigItem(item)) {
    return;
  }

  const hostedRepository = resolveHostedRepository(
    item.remoteInfo,
    getRemoteHostingCustomProviders()
  );
  const remoteHomepageUrl = hostedRepository
    ? buildRepositoryHomeUrl(hostedRepository)
    : undefined;

  if (!remoteHomepageUrl) {
    vscode.window.showErrorMessage(
      `Remote '${item.remoteInfo.name}' does not point to a supported hosted repository URL.`
    );
    return;
  }

  await vscode.env.openExternal(vscode.Uri.parse(remoteHomepageUrl));
}

async function handleRenameRemote(
  item: BranchTreeItem,
  commandContext: CommandContext
): Promise<void> {
  if (!isRemoteConfigItem(item)) {
    return;
  }

  const existingRemoteNames = new Set(
    (await getRemotes(item.repoRoot)).filter((remoteName) => remoteName !== item.remoteInfo.name)
  );
  const remoteNameInput = await vscode.window.showInputBox({
    prompt: `Rename remote '${item.remoteInfo.name}' to:`,
    value: item.remoteInfo.name,
    validateInput: (value) => validateRemoteNameInput(value, item.remoteInfo.name, existingRemoteNames),
  });
  if (!remoteNameInput) {
    return;
  }

  const newRemoteName = remoteNameInput.trim();

  try {
    await renameRemote(item.repoRoot, item.remoteInfo.name, newRemoteName);
    await commandContext.showSuccessAndRefresh(
      `Renamed remote '${item.remoteInfo.name}' to '${newRemoteName}'.`,
      {
        sections: [...REMOTE_SECTIONS_TO_REFRESH],
        repoRoots: [item.repoRoot],
        fetchRemoteState: false,
      }
    );
  } catch (error) {
    commandContext.showCommandError(`Failed to rename remote '${item.remoteInfo.name}'`, error);
  }
}

async function handleSetRemoteFetchUrl(
  item: BranchTreeItem,
  commandContext: CommandContext
): Promise<void> {
  if (!isRemoteConfigItem(item)) {
    return;
  }

  const remoteUrlInput = await vscode.window.showInputBox({
    prompt: `Set fetch URL for remote '${item.remoteInfo.name}'`,
    value: item.remoteInfo.fetchUrl,
    placeHolder: REMOTE_URL_PLACEHOLDER,
    validateInput: (value) => validateRemoteUrlInput(value),
  });
  if (!remoteUrlInput) {
    return;
  }

  const remoteUrl = remoteUrlInput.trim();

  try {
    await setRemoteFetchUrl(item.repoRoot, item.remoteInfo.name, remoteUrl);
    await commandContext.showSuccessAndRefresh(
      `Updated fetch URL for remote '${item.remoteInfo.name}'.`,
      {
        sections: [...REMOTE_SECTIONS_TO_REFRESH],
        repoRoots: [item.repoRoot],
        fetchRemoteState: false,
      }
    );
  } catch (error) {
    commandContext.showCommandError(`Failed to update fetch URL for remote '${item.remoteInfo.name}'`, error);
  }
}

async function handleSetRemotePushUrl(
  item: BranchTreeItem,
  commandContext: CommandContext
): Promise<void> {
  if (!isRemoteConfigItem(item)) {
    return;
  }

  const remoteUrlInput = await vscode.window.showInputBox({
    prompt: `Set push URL for remote '${item.remoteInfo.name}'`,
    value: item.remoteInfo.pushUrl,
    placeHolder: REMOTE_URL_PLACEHOLDER,
    validateInput: (value) => validateRemoteUrlInput(value),
  });
  if (!remoteUrlInput) {
    return;
  }

  const remoteUrl = remoteUrlInput.trim();

  try {
    await setRemotePushUrl(item.repoRoot, item.remoteInfo.name, remoteUrl);
    await commandContext.showSuccessAndRefresh(
      `Updated push URL for remote '${item.remoteInfo.name}'.`,
      {
        sections: [...REMOTE_SECTIONS_TO_REFRESH],
        repoRoots: [item.repoRoot],
        fetchRemoteState: false,
      }
    );
  } catch (error) {
    commandContext.showCommandError(`Failed to update push URL for remote '${item.remoteInfo.name}'`, error);
  }
}

async function handleRemoveRemote(
  item: BranchTreeItem,
  commandContext: CommandContext
): Promise<void> {
  if (!isRemoteConfigItem(item)) {
    return;
  }

  const confirmation = await vscode.window.showWarningMessage(
    [
      `Remove remote '${item.remoteInfo.name}'?`,
      `Fetch URL: ${item.remoteInfo.fetchUrl}`,
      item.remoteInfo.pushUrl !== item.remoteInfo.fetchUrl
        ? `Push URL: ${item.remoteInfo.pushUrl}`
        : '',
    ]
      .filter(Boolean)
      .join('\n'),
    { modal: true },
    REMOVE_REMOTE_ACTION
  );
  if (confirmation !== REMOVE_REMOTE_ACTION) {
    return;
  }

  try {
    await removeRemote(item.repoRoot, item.remoteInfo.name);
    await commandContext.showSuccessAndRefresh(
      `Removed remote '${item.remoteInfo.name}'.`,
      {
        sections: [...REMOTE_SECTIONS_TO_REFRESH],
        repoRoots: [item.repoRoot],
        fetchRemoteState: false,
      }
    );
  } catch (error) {
    commandContext.showCommandError(`Failed to remove remote '${item.remoteInfo.name}'`, error);
  }
}

function isRemoteConfigItem(
  item: BranchTreeItem | undefined
): item is BranchTreeItem & { repoRoot: string; remoteInfo: RemoteConfigInfo } {
  return Boolean(item?.repoRoot && item.remoteInfo && item.nodeType === 'remoteConfig');
}

function resolveSuggestedRemoteName(
  existingRemoteNames: ReadonlySet<string>
): string | undefined {
  if (!existingRemoteNames.has('origin')) {
    return 'origin';
  }

  return existingRemoteNames.has('upstream') ? undefined : 'upstream';
}

const DEFAULT_GITHUB_HOST = 'github.com';

interface GitHubOwnerIdentity {
  login: string;
  host: string;
}

async function resolveSuggestedRemoteUrl(
  repoRoot: string,
  isFirstRemote: boolean
): Promise<string | undefined> {
  if (!isFirstRemote) {
    return undefined;
  }

  const repoName = sanitizeGitHubRepositoryName(basename(repoRoot));
  if (!repoName) {
    return undefined;
  }

  const owner = await resolveGitHubOwnerIdentity(repoRoot);
  return owner ? `https://${owner.host}/${owner.login}/${repoName}.git` : undefined;
}

function sanitizeGitHubRepositoryName(value: string): string | undefined {
  const normalized = value.trim().replace(/\.git$/iu, '');
  if (!normalized || normalized.length > 100 || normalized === '.' || normalized === '..') {
    return undefined;
  }

  return /^[A-Za-z0-9._-]+$/u.test(normalized) ? normalized : undefined;
}

async function resolveGitHubOwnerIdentity(repoRoot: string): Promise<GitHubOwnerIdentity | undefined> {
  const sessionIdentity = await resolveGitHubSessionIdentity();
  if (sessionIdentity) {
    return sessionIdentity;
  }

  const configuredLogin = (await readGitConfig(repoRoot, 'github.user').catch(() => null))?.trim();
  if (isGitHubLogin(configuredLogin)) {
    return { login: configuredLogin, host: DEFAULT_GITHUB_HOST };
  }

  const ghLogin = await resolveGhCliUserLogin();
  return ghLogin ? { login: ghLogin, host: DEFAULT_GITHUB_HOST } : undefined;
}

const GITHUB_SESSION_SCOPE_SETS: readonly (readonly string[])[] = [
  [],
  ['read:user'],
  ['repo'],
  ['repo', 'workflow'],
];

async function resolveGitHubSessionIdentity(): Promise<GitHubOwnerIdentity | undefined> {
  // An existing GitHub session may have been created with arbitrary scopes
  // (for example by Copilot), and different scope sets return different
  // sessions, some of which carry a display name instead of the login.
  // Try a few common scope sets and accept the first account that yields a
  // plausible login; never prompt to create a session.
  for (const scopes of GITHUB_SESSION_SCOPE_SETS) {
    try {
      const session = await vscode.authentication.getSession('github', [...scopes], {
        createIfNone: false,
      });
      const identity = pickGitHubIdentity(session?.account?.label, session?.account?.id);
      if (identity) {
        return identity;
      }
    } catch {
      // Fall through to the next lookup / config fallback.
    }
  }

  return undefined;
}

function pickGitHubIdentity(...candidates: readonly (string | undefined)[]): GitHubOwnerIdentity | undefined {
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }

    // GitHub Enterprise labels append " - <host>" to the login.
    const [loginPart, hostPart] = candidate.split(' - ');
    const login = loginPart?.trim();
    if (!isGitHubLogin(login)) {
      continue;
    }

    const host = hostPart?.trim();
    if (host === undefined) {
      return { login, host: DEFAULT_GITHUB_HOST };
    }

    if (isGitHubHost(host)) {
      return { login, host };
    }
  }

  return undefined;
}

function isGitHubHost(value: string): boolean {
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/u.test(value);
}

async function resolveGhCliUserLogin(): Promise<string | undefined> {
  try {
    const content = await readFile(resolveGhHostsPath(), 'utf8');
    return parseGhHostsUserLogin(content);
  } catch {
    return undefined;
  }
}

function resolveGhHostsPath(): string {
  if (process.env.GH_CONFIG_DIR) {
    return join(process.env.GH_CONFIG_DIR, 'hosts.yml');
  }

  if (process.env.XDG_CONFIG_HOME) {
    return join(process.env.XDG_CONFIG_HOME, 'gh', 'hosts.yml');
  }

  if (process.platform === 'win32' && process.env.APPDATA) {
    return join(process.env.APPDATA, 'GitHub CLI', 'hosts.yml');
  }

  return join(homedir(), '.config', 'gh', 'hosts.yml');
}

function parseGhHostsUserLogin(content: string): string | undefined {
  let inGitHubComSection = false;

  for (const rawLine of content.split(/\r?\n/u)) {
    if (/^github\.com:\s*$/u.test(rawLine)) {
      inGitHubComSection = true;
      continue;
    }

    if (!inGitHubComSection) {
      continue;
    }

    if (/^\s*(#|$)/u.test(rawLine)) {
      continue;
    }

    if (/^\S/u.test(rawLine)) {
      break;
    }

    const userMatch = rawLine.match(/^\s+user:\s*(?:"([^"]+)"|'([^']+)'|(\S+))\s*$/u);
    const login = userMatch?.[1] ?? userMatch?.[2] ?? userMatch?.[3];
    if (login) {
      return isGitHubLogin(login) ? login : undefined;
    }
  }

  return undefined;
}

function isGitHubLogin(value: string | null | undefined): value is string {
  return (
    Boolean(value) &&
    !/^\d+$/u.test(value as string) &&
    /^(?!.*--)[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/u.test(value as string)
  );
}

function validateRemoteNameInput(
  value: string,
  currentName: string | undefined,
  existingRemoteNames: ReadonlySet<string>
): string | undefined {
  const normalizedValue = value.trim();
  if (!normalizedValue) {
    return 'Remote name cannot be empty.';
  }

  if (/\s/u.test(normalizedValue)) {
    return 'Remote name cannot contain whitespace.';
  }

  if (currentName && normalizedValue === currentName) {
    return 'Please enter a different remote name.';
  }

  if (existingRemoteNames.has(normalizedValue)) {
    return `Remote '${normalizedValue}' already exists.`;
  }

  return undefined;
}

function validateRemoteUrlInput(
  value: string,
  options: {
    allowBlank?: boolean;
  } = {}
): string | undefined {
  const normalizedValue = value.trim();

  if (!normalizedValue) {
    return options.allowBlank ? undefined : 'Remote URL cannot be empty.';
  }

  const hasExplicitScheme = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//u.test(normalizedValue);
  if (hasExplicitScheme) {
    try {
      new URL(normalizedValue);
    } catch {
      return 'Remote URL must be a valid URL.';
    }
  }

  return undefined;
}

function getRemoteHostingCustomProviders(): readonly CustomRemoteHostingProvider[] {
  return parseCustomRemoteHostingProviders(
    vscode.workspace
      .getConfiguration('gitBranchesPanel')
      .get<unknown[]>(REMOTE_HOSTING_CUSTOM_PROVIDERS_SETTING, [])
  );
}
