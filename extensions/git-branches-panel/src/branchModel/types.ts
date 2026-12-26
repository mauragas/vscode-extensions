export type RemoteTrackingState = 'live' | 'stale';
export type HookSource = 'local' | 'shared';
export type CreatedFromDisplayKind = 'exact' | 'inferred';

export interface RemoteConfigInfo {
  name: string;
  fetchUrl: string;
  pushUrl: string;
  isDefault?: boolean;
  hostProvider?: string;
}

export interface BranchInfo {
  name: string;
  isCurrent: boolean;
  scope?: 'local' | 'remote' | 'tag' | 'stash' | 'worktree' | 'hook';
  remoteName?: string;
  remoteTrackingState?: RemoteTrackingState;
  lastCommit?: string;
  lastCommitDate?: string;
  lastCommitTimestamp?: number;
  stashRevision?: string;
  stashRef?: string;
  upstreamName?: string;
  aheadCount?: number;
  behindCount?: number;
  upstreamMissing?: boolean;
  isPinned?: boolean;
  isSyncing?: boolean;
  isDeletionProtected?: boolean;
  createdFromRef?: string;
  createdFromDisplayName?: string;
  createdFromDisplayKind?: CreatedFromDisplayKind;
  sourceBehindCount?: number;
  sourceRefMissing?: boolean;
  worktreePath?: string;
  worktreeRef?: string;
  worktreeIsBare?: boolean;
  worktreeLockedReason?: string;
  worktreePrunableReason?: string;
  hookName?: string;
  hookPath?: string;
  hookRelativePath?: string;
  hookSource?: HookSource;
  hookEnabled?: boolean;
  hookActive?: boolean;
  hookOverridden?: boolean;
  isRemoteTag?: boolean;
}

export interface BranchSyncState {
  aheadCount: number;
  behindCount: number;
  upstreamMissing: boolean;
}

export type BranchSortOrder = 'alphabetical' | 'recent';
export type TagSortOrder = BranchSortOrder | 'versionAscending' | 'versionDescending';
export type TreeContainerScope = 'local' | 'remote' | 'remoteConfig' | 'tag' | 'stash' | 'worktree' | 'hook';

export interface TreeRepository {
  kind: 'repository';
  label: string;
  path: string;
  repoRoot: string;
  description?: string;
  isActive?: boolean;
  currentBranchBusy?: boolean;
  currentBranchNeedsPublish?: boolean;
  expanded?: boolean;
  children: TreeSection[];
}

export interface TreeSection {
  kind: 'section';
  label: string;
  path: string;
  scope: TreeContainerScope;
  repoRoot: string;
  expanded?: boolean;
  children: TreeChildNode[];
}

export interface TreeFolder {
  kind: 'folder';
  label: string;
  path: string;
  scope: TreeContainerScope;
  repoRoot: string;
  expanded?: boolean;
  children: TreeChildNode[];
}

export interface TreeBranch {
  kind: 'branch';
  info: BranchInfo;
  fullName: string;
  label: string;
  path: string;
  repoRoot: string;
}

export interface TreeRemote {
  kind: 'remote';
  info: RemoteConfigInfo;
  fullName: string;
  label: string;
  path: string;
  repoRoot: string;
}

export interface TreeEmptySectionItem {
  kind: 'empty';
  label: string;
  path: string;
  scope: TreeContainerScope;
  repoRoot: string;
}

export type TreeChildNode = TreeFolder | TreeBranch | TreeRemote | TreeEmptySectionItem;
export type BranchTreeNode =
  | TreeRepository
  | TreeSection
  | TreeFolder
  | TreeBranch
  | TreeRemote
  | TreeEmptySectionItem;
