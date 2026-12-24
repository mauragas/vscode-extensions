import * as vscode from 'vscode';

import type { BranchInfo } from '../branchModel';
import {
  DEFAULT_PROTECTED_BRANCH_NAMES,
  isBranchProtectedFromDeletion,
  normalizeConfiguredBranchNames,
} from '../branchRules';
import { getErrorMessage } from '../errorUtils';
import {
  createBranch,
  deleteBranch,
  fetchAllRemotes,
  fetchBranch,
  fetchRemoteState,
  getBranches,
  getRemoteBranches,
  getRemotes,
  parseRemoteBranchReference,
  pullBranchChanges,
  resolveBranchSyncTarget,
  type SyncBranchResult,
} from '../git';
import {
  discardLocalChanges,
  looksLikeCheckoutConflictError,
  promptForConflictRecoveryAction,
  promptForRecoveryBranchName,
} from './conflictRecovery';

const BEFORE_CHECKOUT_ACTION_SETTING = 'checkout.beforeCheckoutAction';
const AFTER_CHECKOUT_PRUNE_SETTING = 'checkout.afterCheckoutPruneMissingUpstreamBranches';
const PROTECTED_BRANCH_NAMES_SETTING = 'protectedBranchNames';
const NORMALIZE_NEW_BRANCH_NAMES_SETTING = 'normalizeNewBranchNames';
const LOCAL_BRANCH_REF_PREFIX = 'refs/heads/';
const BEFORE_CHECKOUT_ACTIONS = [
  'none',
  'fetchSelectedBranch',
  'fetchAllBranches',
  'fetchAllAndPruneBranches',
  'pullSelectedBranch',
  'fetchAllAndPruneBranchesAndPullSelectedBranch',
] as const;

export type BeforeCheckoutAction = (typeof BEFORE_CHECKOUT_ACTIONS)[number];

export interface CheckoutHookSettings {
  readonly beforeCheckoutAction: BeforeCheckoutAction;
  readonly afterCheckoutPruneMissingUpstreamBranches: boolean;
}

export interface CheckoutHookTargetItem {
  readonly nodeType: string;
  readonly branchName?: string;
  readonly branchInfo?: BranchInfo;
}

export type BeforeCheckoutOutcome =
  | { kind: 'ok'; summary: string }
  | { kind: 'skipped'; reason: string }
  | { kind: 'fetchFailed'; message: string }
  | { kind: 'pullFailed'; error: unknown }
  | { kind: 'pullRecoveredWithoutPull'; newBranchName: string }
  | { kind: 'pullCancelled' };

export interface MissingUpstreamPrunePlan {
  deletableBranchNames: string[];
  skippedCurrentBranchNames: string[];
  skippedProtectedBranchNames: string[];
}

export interface MissingUpstreamPruneResult {
  deletedBranchNames: string[];
  failedBranches: Array<{
    label: string;
    reason: string;
  }>;
}

type FetchSelectedTargetResolution =
  | { kind: 'target'; remoteName: string; branchName: string; displayName: string }
  | { kind: 'skip'; reason: string };

type PullTargetResolution =
  | { kind: 'target'; localBranchName: string }
  | { kind: 'skip'; reason: string };

type PullBeforeCheckoutResult =
  | { kind: 'pulled'; result: SyncBranchResult }
  | { kind: 'recoveredWithoutPull'; newBranchName: string }
  | { kind: 'cancelled' }
  | { kind: 'failed'; error: unknown };

export function readCheckoutHookSettings(): CheckoutHookSettings {
  const configuration = vscode.workspace.getConfiguration('gitBranchesPanel');
  const configuredAction = configuration.get<string>(BEFORE_CHECKOUT_ACTION_SETTING, 'none');
  const beforeCheckoutAction = (BEFORE_CHECKOUT_ACTIONS as readonly string[]).includes(
    configuredAction
  )
    ? (configuredAction as BeforeCheckoutAction)
    : 'none';

  return {
    beforeCheckoutAction,
    afterCheckoutPruneMissingUpstreamBranches: configuration.get<boolean>(
      AFTER_CHECKOUT_PRUNE_SETTING,
      false
    ),
  };
}

export async function buildBeforeCheckoutProgressTitle(
  action: BeforeCheckoutAction,
  repoRoot: string,
  item: CheckoutHookTargetItem
): Promise<string> {
  switch (action) {
    case 'fetchSelectedBranch': {
      const resolution = await resolveFetchSelectedTarget(repoRoot, item).catch(
        (): FetchSelectedTargetResolution => ({ kind: 'skip', reason: '' })
      );
      return resolution.kind === 'target'
        ? `Fetching '${resolution.displayName}' before checkout…`
        : `Checking out '${getCheckoutDisplayName(item)}'…`;
    }
    case 'fetchAllBranches':
      return 'Fetching all remotes…';
    case 'fetchAllAndPruneBranches':
      return 'Fetching and pruning remotes…';
    case 'pullSelectedBranch':
      return `Pulling '${getPullDisplayName(item)}'…`;
    case 'fetchAllAndPruneBranchesAndPullSelectedBranch':
      return `Fetching and pruning remotes, then pulling '${getPullDisplayName(item)}'…`;
    default:
      return `Checking out '${getCheckoutDisplayName(item)}'…`;
  }
}

export async function runBeforeCheckoutAction(
  action: BeforeCheckoutAction,
  repoRoot: string,
  item: CheckoutHookTargetItem
): Promise<BeforeCheckoutOutcome> {
  switch (action) {
    case 'fetchSelectedBranch': {
      const resolution = await resolveFetchSelectedTarget(repoRoot, item);
      if (resolution.kind === 'skip') {
        return { kind: 'skipped', reason: resolution.reason };
      }

      try {
        await fetchBranch(repoRoot, resolution.remoteName, resolution.branchName);
        return { kind: 'ok', summary: `Fetched '${resolution.displayName}'.` };
      } catch (error) {
        return { kind: 'fetchFailed', message: getErrorMessage(error) };
      }
    }
    case 'fetchAllBranches': {
      try {
        await fetchAllRemotes(repoRoot);
        return { kind: 'ok', summary: 'Fetched all remotes.' };
      } catch (error) {
        return { kind: 'fetchFailed', message: getErrorMessage(error) };
      }
    }
    case 'fetchAllAndPruneBranches': {
      try {
        await fetchRemoteState(repoRoot);
        return { kind: 'ok', summary: 'Fetched all remotes and pruned deleted refs.' };
      } catch (error) {
        return { kind: 'fetchFailed', message: getErrorMessage(error) };
      }
    }
    case 'pullSelectedBranch':
      return runPullSelectedBranchAction(repoRoot, item);
    case 'fetchAllAndPruneBranchesAndPullSelectedBranch': {
      let fetchClause: string;
      try {
        await fetchRemoteState(repoRoot);
        fetchClause = 'Fetched all remotes and pruned deleted refs.';
      } catch (error) {
        fetchClause = `Before-checkout fetch failed: ${withTrailingPeriod(getErrorMessage(error))}`;
      }

      const pullOutcome = await runPullSelectedBranchAction(repoRoot, item);
      switch (pullOutcome.kind) {
        case 'ok':
          return { kind: 'ok', summary: `${fetchClause} ${pullOutcome.summary}` };
        case 'skipped':
          return { kind: 'skipped', reason: `${fetchClause} ${pullOutcome.reason}` };
        default:
          return pullOutcome;
      }
    }
    default:
      return { kind: 'ok', summary: '' };
  }
}

async function runPullSelectedBranchAction(
  repoRoot: string,
  item: CheckoutHookTargetItem
): Promise<BeforeCheckoutOutcome> {
  const resolution = await resolvePullTarget(repoRoot, item);
  if (resolution.kind === 'skip') {
    return { kind: 'skipped', reason: resolution.reason };
  }

  const pullResult = await pullBranchBeforeCheckout(repoRoot, resolution.localBranchName);
  switch (pullResult.kind) {
    case 'pulled':
      return {
        kind: 'ok',
        summary: pullResult.result.didPull
          ? `Pulled '${resolution.localBranchName}'.`
          : `'${resolution.localBranchName}' is already up to date.`,
      };
    case 'recoveredWithoutPull':
      return { kind: 'pullRecoveredWithoutPull', newBranchName: pullResult.newBranchName };
    case 'cancelled':
      return { kind: 'pullCancelled' };
    case 'failed':
      return { kind: 'pullFailed', error: pullResult.error };
  }
}

function withTrailingPeriod(message: string): string {
  return message.endsWith('.') ? message : `${message}.`;
}

export async function remoteTrackingRefExists(
  repoRoot: string,
  remoteBranchName: string
): Promise<boolean> {
  const remoteBranches = await getRemoteBranches(repoRoot);
  return remoteBranches.some((branch) => branch.name === remoteBranchName);
}

export function buildMissingUpstreamPrunePlan(
  branches: readonly BranchInfo[]
): MissingUpstreamPrunePlan {
  const protectedBranchNames = getProtectedBranchNames();
  const deletableBranchNames: string[] = [];
  const skippedCurrentBranchNames: string[] = [];
  const skippedProtectedBranchNames: string[] = [];

  for (const branch of branches) {
    if ((branch.scope ?? 'local') !== 'local' || !branch.upstreamMissing) {
      continue;
    }

    if (isBranchProtectedFromDeletion(branch, protectedBranchNames)) {
      skippedProtectedBranchNames.push(branch.name);
      continue;
    }

    if (branch.isCurrent) {
      skippedCurrentBranchNames.push(branch.name);
      continue;
    }

    deletableBranchNames.push(branch.name);
  }

  return {
    deletableBranchNames,
    skippedCurrentBranchNames,
    skippedProtectedBranchNames,
  };
}

export async function pruneMissingUpstreamBranchesForRepository(
  repoRoot: string,
  branchNames: readonly string[]
): Promise<MissingUpstreamPruneResult> {
  const deletedBranchNames: string[] = [];
  const failedBranches: MissingUpstreamPruneResult['failedBranches'] = [];

  for (const branchName of branchNames) {
    try {
      await deleteBranch(repoRoot, branchName, true);
      deletedBranchNames.push(branchName);
    } catch (error) {
      failedBranches.push({
        label: branchName,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    deletedBranchNames,
    failedBranches,
  };
}

export async function runAfterCheckoutPrune(repoRoot: string): Promise<string[]> {
  const prunePlan = buildMissingUpstreamPrunePlan(await getBranches(repoRoot));

  if (prunePlan.deletableBranchNames.length === 0) {
    return buildSkippedPruneClauses(prunePlan, 'past');
  }

  const confirmation = await vscode.window.showWarningMessage(
    buildAfterCheckoutPruneConfirmationMessage(prunePlan),
    { modal: true },
    'Prune'
  );
  if (confirmation !== 'Prune') {
    return [
      'Cancelled pruning local branches with missing upstreams.',
      ...buildSkippedPruneClauses(prunePlan, 'past'),
    ];
  }

  const pruneResult = await pruneMissingUpstreamBranchesForRepository(
    repoRoot,
    prunePlan.deletableBranchNames
  );
  const clauses = [
    `Pruned ${pruneResult.deletedBranchNames.length} local ${pluralize(
      'branch',
      pruneResult.deletedBranchNames.length
    )} with missing upstreams.`,
    ...buildSkippedPruneClauses(prunePlan, 'past'),
  ];

  if (pruneResult.failedBranches.length > 0) {
    clauses.push(`Failures: ${formatFailureList(pruneResult.failedBranches)}.`);
  }

  return clauses;
}

async function resolveFetchSelectedTarget(
  repoRoot: string,
  item: CheckoutHookTargetItem
): Promise<FetchSelectedTargetResolution> {
  if (!item.branchName) {
    return { kind: 'skip', reason: 'No branch was selected to fetch.' };
  }

  if (item.nodeType === 'remoteBranch') {
    const remoteReference = parseRemoteBranchReference(item.branchName);
    if (!remoteReference) {
      return {
        kind: 'skip',
        reason: `Skipped fetching '${item.branchName}' because it is not a valid remote branch.`,
      };
    }

    const remotes = await getRemotes(repoRoot);
    if (!remotes.includes(remoteReference.remoteName)) {
      return {
        kind: 'skip',
        reason: `Skipped fetching '${item.branchName}' because remote '${remoteReference.remoteName}' is no longer configured.`,
      };
    }

    const remoteBranches = await getRemoteBranches(repoRoot);
    if (!remoteBranches.some((branch) => branch.name === item.branchName)) {
      return {
        kind: 'skip',
        reason: `Skipped fetching '${item.branchName}' because the remote-tracking ref no longer exists.`,
      };
    }

    return {
      kind: 'target',
      remoteName: remoteReference.remoteName,
      branchName: remoteReference.branchName,
      displayName: remoteReference.fullName,
    };
  }

  const localBranchName = normalizeLocalBranchName(item.branchName);
  const freshBranch = (await getBranches(repoRoot)).find(
    (branch) => normalizeLocalBranchName(branch.name) === localBranchName
  );
  if (freshBranch?.upstreamMissing || item.branchInfo?.upstreamMissing) {
    return {
      kind: 'skip',
      reason: `Skipped fetching '${localBranchName}' because its tracked upstream no longer exists.`,
    };
  }

  let syncTarget: Awaited<ReturnType<typeof resolveBranchSyncTarget>>;
  try {
    syncTarget = await resolveBranchSyncTarget(repoRoot, localBranchName);
  } catch (error) {
    return {
      kind: 'skip',
      reason: `Skipped fetching '${localBranchName}': ${getErrorMessage(error)}`,
    };
  }

  const remotes = await getRemotes(repoRoot);
  if (!remotes.includes(syncTarget.remoteName)) {
    return {
      kind: 'skip',
      reason: `Skipped fetching '${localBranchName}' because remote '${syncTarget.remoteName}' is no longer configured.`,
    };
  }

  if (!syncTarget.hasConfiguredUpstream) {
    const remoteBranches = await getRemoteBranches(repoRoot);
    if (!remoteBranches.some((branch) => branch.name === syncTarget.upstreamName)) {
      return {
        kind: 'skip',
        reason: `Skipped fetching '${localBranchName}' because it has no upstream configured.`,
      };
    }
  }

  return {
    kind: 'target',
    remoteName: syncTarget.remoteName,
    branchName: syncTarget.remoteBranchName,
    displayName: syncTarget.upstreamName,
  };
}

async function resolvePullTarget(
  repoRoot: string,
  item: CheckoutHookTargetItem
): Promise<PullTargetResolution> {
  if (!item.branchName) {
    return { kind: 'skip', reason: 'No branch was selected to pull.' };
  }

  if (item.nodeType === 'remoteBranch') {
    const remoteReference = parseRemoteBranchReference(item.branchName);
    if (!remoteReference) {
      return {
        kind: 'skip',
        reason: `Skipped pulling '${item.branchName}' because it is not a valid remote branch.`,
      };
    }

    const localBranchName = remoteReference.branchName;
    const freshBranch = (await getBranches(repoRoot)).find(
      (branch) => normalizeLocalBranchName(branch.name) === localBranchName
    );
    if (!freshBranch) {
      return {
        kind: 'skip',
        reason: `Skipped pulling '${item.branchName}' because local branch '${localBranchName}' does not exist yet.`,
      };
    }

    if (!freshBranch.upstreamName || freshBranch.upstreamMissing) {
      return {
        kind: 'skip',
        reason: `Skipped pulling '${localBranchName}' because it has no upstream to pull from.`,
      };
    }

    return { kind: 'target', localBranchName };
  }

  const localBranchName = normalizeLocalBranchName(item.branchName);
  const freshBranch = (await getBranches(repoRoot)).find(
    (branch) => normalizeLocalBranchName(branch.name) === localBranchName
  );
  if (freshBranch && (!freshBranch.upstreamName || freshBranch.upstreamMissing)) {
    return {
      kind: 'skip',
      reason: `Skipped pulling '${localBranchName}' because it has no upstream to pull from.`,
    };
  }

  return { kind: 'target', localBranchName };
}

async function pullBranchBeforeCheckout(
  repoRoot: string,
  branchName: string
): Promise<PullBeforeCheckoutResult> {
  try {
    return { kind: 'pulled', result: await pullBranchChanges(repoRoot, branchName) };
  } catch (error) {
    if (!looksLikeCheckoutConflictError(error)) {
      return { kind: 'failed', error };
    }

    const action = await promptForConflictRecoveryAction({
      branchName,
      operationDescription: 'Pulling',
      discardActionLabel: 'Discard local changes and retry',
    });

    if (action === 'createBranch') {
      const newBranchName = await promptForRecoveryBranchName({
        prompt: `Create a branch to keep the current changes before pulling '${branchName}'`,
        normalize: shouldNormalizeNewBranchNames(),
      });

      if (!newBranchName) {
        return { kind: 'cancelled' };
      }

      try {
        await createBranch(repoRoot, newBranchName);
        return { kind: 'recoveredWithoutPull', newBranchName };
      } catch (createError) {
        return { kind: 'failed', error: createError };
      }
    }

    if (action === 'discardAndRetry') {
      try {
        await discardLocalChanges(repoRoot);
        return { kind: 'pulled', result: await pullBranchChanges(repoRoot, branchName) };
      } catch (retryError) {
        return { kind: 'failed', error: retryError };
      }
    }

    return { kind: 'cancelled' };
  }
}

function buildAfterCheckoutPruneConfirmationMessage(prunePlan: MissingUpstreamPrunePlan): string {
  const parts = [
    `Prune ${prunePlan.deletableBranchNames.length} local ${pluralize(
      'branch',
      prunePlan.deletableBranchNames.length
    )} with missing upstreams?`,
    buildNamePreview(prunePlan.deletableBranchNames),
    ...buildSkippedPruneClauses(prunePlan, 'future'),
  ];

  return parts.filter(Boolean).join(' ');
}

function buildSkippedPruneClauses(
  prunePlan: MissingUpstreamPrunePlan,
  style: 'past' | 'future'
): string[] {
  const clauses: string[] = [];
  const skippedProtected = pluralize('branch', prunePlan.skippedProtectedBranchNames.length);
  const skippedCurrent = pluralize('branch', prunePlan.skippedCurrentBranchNames.length);

  if (prunePlan.skippedProtectedBranchNames.length > 0) {
    clauses.push(
      style === 'past'
        ? `Skipped protected ${skippedProtected}: ${formatNameList(prunePlan.skippedProtectedBranchNames)}.`
        : `Protected ${skippedProtected} will be skipped: ${formatNameList(prunePlan.skippedProtectedBranchNames)}.`
    );
  }

  if (prunePlan.skippedCurrentBranchNames.length > 0) {
    clauses.push(
      style === 'past'
        ? `Skipped current ${skippedCurrent}: ${formatNameList(prunePlan.skippedCurrentBranchNames)}.`
        : `Current ${skippedCurrent} will be skipped: ${formatNameList(prunePlan.skippedCurrentBranchNames)}.`
    );
  }

  return clauses;
}

function getCheckoutDisplayName(item: CheckoutHookTargetItem): string {
  return item.branchName ?? 'branch';
}

export function getPullDisplayName(item: CheckoutHookTargetItem): string {
  if (!item.branchName) {
    return 'branch';
  }

  if (item.nodeType === 'remoteBranch') {
    return parseRemoteBranchReference(item.branchName)?.branchName ?? item.branchName;
  }

  return normalizeLocalBranchName(item.branchName);
}

function normalizeLocalBranchName(branchName: string): string {
  return branchName.startsWith(LOCAL_BRANCH_REF_PREFIX)
    ? branchName.slice(LOCAL_BRANCH_REF_PREFIX.length)
    : branchName;
}

function getProtectedBranchNames(): string[] {
  return normalizeConfiguredBranchNames(
    vscode.workspace
      .getConfiguration('gitBranchesPanel')
      .get<string[]>(PROTECTED_BRANCH_NAMES_SETTING, [...DEFAULT_PROTECTED_BRANCH_NAMES])
  );
}

function shouldNormalizeNewBranchNames(): boolean {
  return vscode.workspace
    .getConfiguration('gitBranchesPanel')
    .get<boolean>(NORMALIZE_NEW_BRANCH_NAMES_SETTING, false);
}

function buildNamePreview(names: readonly string[]): string {
  if (names.length === 0) {
    return '';
  }

  return `Targets: ${formatNameList(names, 5)}.`;
}

function formatNameList(names: readonly string[], limit = 3): string {
  if (names.length <= limit) {
    return names.join(', ');
  }

  const remaining = names.length - limit;
  return `${names.slice(0, limit).join(', ')}, and ${remaining} more`;
}

function formatFailureList(
  failures: ReadonlyArray<{ label: string; reason: string }>
): string {
  return failures.map((failure) => `${failure.label} (${failure.reason})`).join('; ');
}

function pluralize(noun: string, count: number): string {
  if (count === 1) {
    return noun;
  }

  if (/[^aeiou]y$/iu.test(noun)) {
    return `${noun.slice(0, -1)}ies`;
  }

  return /(s|x|z|ch|sh)$/u.test(noun) ? `${noun}es` : `${noun}s`;
}
