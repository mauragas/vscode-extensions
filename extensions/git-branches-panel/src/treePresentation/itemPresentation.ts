import {
  buildBranchDescription,
  canUpdateFromSourceBranch,
  formatSourceBranchStatus,
  formatSyncStatus,
  getCreatedFromLabel,
  getCreatedFromStatusLabel,
  getPublishTargetName,
  isPublishableBranch,
} from '../branchModel/descriptions';
import type {
  BranchInfo,
  BranchTreeNode,
  TreeBranch,
  TreeContainerScope,
} from '../branchModel/types';
import type {
  NodeType,
  TreeItemIconDescriptor,
  TreeItemPresentation,
} from './types';
import { getContainerNodeKey } from './containerLookup';

export function buildTreeItemPresentation(
  node: BranchTreeNode,
  currentBranchInfo?: BranchInfo
): TreeItemPresentation {
  if (node.kind === 'repository') {
    const containerKey = getContainerNodeKey(node);

    return {
      nodeType: 'repository',
      label: node.label,
      id: containerKey,
      contextValue: getRepositoryContextValue(node),
      collapsibleState: node.expanded || node.isActive ? 'expanded' : 'collapsed',
      icon: node.isActive
        ? {
            id: 'repo',
            colorId: 'gitDecoration.addedResourceForeground',
          }
        : { id: 'repo' },
      description: node.description,
      tooltip: buildRepositoryTooltipContent(node),
      containerKey,
      containerPath: node.path,
      branchName: undefined,
    };
  }

  if (node.kind === 'section') {
    const containerKey = getContainerNodeKey(node);

    return {
      nodeType: 'section',
      label: node.label,
      id: containerKey,
      contextValue: getSectionContextValue(node),
      collapsibleState: node.expanded ? 'expanded' : getSectionCollapsibleState(node.scope),
      icon: { id: getSectionIconId(node.scope) },
      containerKey,
      containerPath: node.path,
      containerScope: node.scope,
    };
  }

  if (node.kind === 'folder') {
    const containerKey = getContainerNodeKey(node);
    const folderIcon = getFolderIcon(node, currentBranchInfo);

    return {
      nodeType: 'folder',
      label: node.label,
      id: containerKey,
      contextValue: getFolderContextValue(node.scope),
      collapsibleState: node.expanded ? 'expanded' : 'collapsed',
      icon: folderIcon,
      containerKey,
      containerPath: node.path,
      containerScope: node.scope,
    };
  }

  if (node.kind === 'remote') {
    return {
      nodeType: 'remoteConfig',
      label: node.label,
      id: `repo:${node.repoRoot}:remote:${node.info.name}`,
      contextValue: 'remoteConfig',
      collapsibleState: 'none',
      icon: { id: 'repo' },
      description: buildRemoteItemDescription(node.info),
      tooltip: buildRemoteTooltipContent(node),
      branchName: undefined,
    };
  }

  if (node.kind === 'empty') {
    return {
      nodeType: 'emptySectionItem',
      label: node.label,
      id: node.repoRoot
        ? `repo:${node.repoRoot}:empty:${node.scope}`
        : `empty:${node.scope}`,
      contextValue: 'emptySectionItem',
      collapsibleState: 'none',
      icon: {},
      containerPath: node.path,
      containerScope: node.scope,
      branchName: undefined,
    };
  }

  const nodeType = resolveNodeType(node.info);
  const syncStatus = shouldShowSyncStatus(nodeType) ? formatSyncStatus(node.info) : '';
  const description = buildTreeItemDescription(node.info, syncStatus);
  const prioritizedLabel = buildTreeItemLabel(
    node.label,
    nodeType,
    node.info.isCurrent
  );
  const activationCommand = resolveActivationCommand(nodeType, node.info.isCurrent);

  return {
    nodeType,
    label: prioritizedLabel,
    id: node.repoRoot
      ? `repo:${node.repoRoot}:${node.info.scope ?? 'local'}:branch:${node.fullName}`
      : `${node.info.scope ?? 'local'}:branch:${node.fullName}`,
    contextValue: getItemContextValue(nodeType, node.info),
    collapsibleState: 'none',
    icon: getItemIcon(nodeType, node.info, currentBranchInfo),
    description,
    tooltip: buildBranchTooltipContent(node),
    branchName: node.fullName,
    command: activationCommand
      ? {
          command: activationCommand,
          title: nodeType === 'hook' ? 'Activate Hook Item' : 'Activate Branch Item',
        }
      : undefined,
  };
}

function buildRepositoryTooltipContent(
  node: Extract<BranchTreeNode, { kind: 'repository' }>
): string {
  const tooltipLines = [`**${node.label}**`, '', `Path: ${node.repoRoot}`];

  if (node.isActive) {
    tooltipLines.push('', '_Active repository_');
  }

  if (node.description) {
    tooltipLines.push('', `Workspace path: ${node.description}`);
  }

  return tooltipLines.join('\n');
}

function getRepositoryContextValue(
  node: Extract<BranchTreeNode, { kind: 'repository' }>
): string {
  const baseContextValue = node.isActive ? 'activeRepository' : 'repository';

  if (node.currentBranchBusy) {
    return `${baseContextValue}:busyCurrentBranch`;
  }

  if (node.currentBranchNeedsPublish) {
    return `${baseContextValue}:publishableCurrentBranch`;
  }

  return baseContextValue;
}

function buildRemoteItemDescription(info: Extract<BranchTreeNode, { kind: 'remote' }>['info']): string | undefined {
  const parts = [info.hostProvider, summarizeRemoteUrl(info.fetchUrl)].filter(Boolean);
  if (parts.length === 0) {
    return undefined;
  }

  return parts.join(' • ');
}

function buildRemoteTooltipContent(
  node: Extract<BranchTreeNode, { kind: 'remote' }>
): string {
  const tooltipLines = [`**${node.info.name}**`, '', `Fetch: ${node.info.fetchUrl}`];

  if (node.info.pushUrl !== node.info.fetchUrl) {
    tooltipLines.push('', `Push: ${node.info.pushUrl}`);
  }

  if (node.info.hostProvider) {
    tooltipLines.push('', `Provider: ${node.info.hostProvider}`);
  }

  if (node.info.isDefault) {
    tooltipLines.push('', '_Default remote_');
  }

  return tooltipLines.join('\n');
}

export function buildBranchTooltipContent(node: TreeBranch): string {
  const isRemoteBranch = node.info.scope === 'remote';
  const isStaleRemoteBranch = isRemoteBranch && node.info.remoteTrackingState === 'stale';
  const isTag = node.info.scope === 'tag';
  const isStash = node.info.scope === 'stash';
  const isHook = node.info.scope === 'hook';
  const isWorktree = node.info.scope === 'worktree';
  const tooltipLines = [`**${node.info.hookName ?? node.info.worktreePath ?? node.fullName}**`];

  if (node.info.isPinned) {
    tooltipLines.push('', '_Pinned item_');
  }

  if (isWorktree) {
    tooltipLines.push('', '_Worktree_');

    if (node.info.isCurrent) {
      tooltipLines.push('', '_Current worktree_');
    }

    if (node.info.worktreeRef) {
      tooltipLines.push('', `Reference: ${node.info.worktreeRef}`);
    }

    if (node.info.worktreeIsBare) {
      tooltipLines.push('', '_Bare worktree_');
    }

    if (node.info.worktreeLockedReason) {
      tooltipLines.push('', `Locked: ${node.info.worktreeLockedReason}`);
    }

    if (node.info.worktreePrunableReason) {
      tooltipLines.push('', `Prunable: ${node.info.worktreePrunableReason}`);
    }

    return tooltipLines.join('\n');
  }

  if (isHook) {
    tooltipLines.push('', '_Git hook_');
    tooltipLines.push('', `Source: ${capitalizeHookSource(node.info.hookSource)}`);
    tooltipLines.push('', `Status: ${resolveHookStatusLabel(node.info)}`);

    if (node.info.hookRelativePath ?? node.info.hookPath) {
      tooltipLines.push('', `Path: ${node.info.hookRelativePath ?? node.info.hookPath}`);
    }

    if (node.info.hookOverridden) {
      tooltipLines.push('', '_Inactive because a shared hooks path is configured_');
    }

    return tooltipLines.join('\n');
  }

  if (isStash) {
    tooltipLines.push('', '_Stash_');
  } else if (isTag) {
    tooltipLines.push('', node.info.isCurrent ? '_Current tag_' : '_Tag_');
  } else if (isRemoteBranch) {
    tooltipLines.push('', isStaleRemoteBranch ? '_Stale remote-tracking ref_' : '_Remote branch_');

    if (node.info.remoteName) {
      tooltipLines.push('', `Remote: ${node.info.remoteName}`);
    }

    if (isStaleRemoteBranch) {
      tooltipLines.push('', '_Remote is no longer configured locally_');
    }
  } else if (node.info.isCurrent) {
    tooltipLines.push('', '_Current branch_');
  }

  if (shouldShowCreatedFromTooltip(node.info)) {
    tooltipLines.push('', `${getCreatedFromLabel(node.info)}: ${node.info.createdFromDisplayName}`);

    const sourceStatus = formatSourceBranchStatus(node.info);
    if (sourceStatus) {
      tooltipLines.push('', `${getCreatedFromStatusLabel(node.info)}: ${sourceStatus}`);
    }
  }

  if (node.info.lastCommitDate) {
    if (isStash) {
      tooltipLines.push('', `Saved: ${node.info.lastCommitDate}`);
    } else {
      tooltipLines.push('', `Last commit: ${node.info.lastCommitDate}`);
    }
  }

  if (isStash) {
    if (node.info.lastCommit) {
      tooltipLines.push('', `Message: ${node.info.lastCommit}`);
    }

    return tooltipLines.join('\n');
  }

  if (!isRemoteBranch && !isTag) {
    if (node.info.upstreamName) {
      tooltipLines.push('', `Upstream: ${node.info.upstreamName}`);

      if (node.info.upstreamMissing) {
        tooltipLines.push('', '_Tracked upstream no longer exists_');
      }
    } else if (isPublishableBranch(node.info)) {
      tooltipLines.push('', `Publish target: ${getPublishTargetName(node.info)}`);
      tooltipLines.push('', '_Not published yet_');
    } else {
      tooltipLines.push('', '_No upstream configured yet_');
    }

    if (!node.info.upstreamMissing) {
      const syncStatus = formatSyncStatus(node.info);
      tooltipLines.push('', syncStatus ? `Sync state: ${syncStatus}` : 'Sync state: up to date');
    }
  }

  if (node.info.lastCommit) {
    tooltipLines.push('', `> ${node.info.lastCommit}`);
  }

  return tooltipLines.join('\n');
}

function buildTreeItemDescription(branch: BranchInfo, syncStatus: string): string | undefined {
  if (branch.scope === 'remote' && branch.remoteTrackingState === 'stale') {
    return ['stale remote', branch.lastCommitDate ?? ''].filter(Boolean).join(' • ');
  }

  const trackedLocalSyncDescription = buildTrackedLocalSyncDescription(branch);
  if (trackedLocalSyncDescription) {
    return trackedLocalSyncDescription;
  }

  if (branch.scope === 'stash' || branch.scope === 'worktree' || branch.scope === 'hook' || !syncStatus) {
    return buildBranchDescription(branch) || undefined;
  }

  return branch.lastCommitDate || undefined;
}

function buildTrackedLocalSyncDescription(branch: BranchInfo): string | undefined {
  if ((branch.scope ?? 'local') !== 'local' || !branch.upstreamName || branch.upstreamMissing) {
    return undefined;
  }

  const behindCount = branch.behindCount ?? 0;
  const aheadCount = branch.aheadCount ?? 0;
  const parts: string[] = [];

  if (behindCount > 0) {
    parts.push(`↓${behindCount}`);
  }

  if (aheadCount > 0) {
    parts.push(`↑${aheadCount}`);
  }

  return parts.length > 0 ? parts.join(' ') : undefined;
}

function shouldShowCreatedFromTooltip(
  branch: Pick<BranchInfo, 'name' | 'createdFromDisplayName' | 'createdFromRef'>
): boolean {
  if (!branch.createdFromDisplayName) {
    return false;
  }

  return !isSelfReferentialCreatedFromRef(branch);
}

function isSelfReferentialCreatedFromRef(
  branch: Pick<BranchInfo, 'name' | 'createdFromRef'>
): boolean {
  if (!branch.createdFromRef) {
    return false;
  }

  if (branch.createdFromRef.startsWith('refs/heads/')) {
    return branch.createdFromRef.slice('refs/heads/'.length) === branch.name;
  }

  if (!branch.createdFromRef.startsWith('refs/remotes/')) {
    return false;
  }

  const remoteRef = branch.createdFromRef.slice('refs/remotes/'.length);
  const firstSeparatorIndex = remoteRef.indexOf('/');
  if (firstSeparatorIndex < 0) {
    return false;
  }

  return remoteRef.slice(firstSeparatorIndex + 1) === branch.name;
}

function getSectionContextValue(node: Extract<BranchTreeNode, { kind: 'section' }>): string {
  if (node.scope === 'hook') {
    return getHooksSectionContextValue(node.children);
  }

  switch (node.scope) {
    case 'local':
      return 'localSection';
    case 'remote':
      return 'remoteSection';
    case 'remoteConfig':
      return 'remotesSection';
    case 'stash':
      return 'stashSection';
    case 'worktree':
      return 'worktreeSection';
    case 'tag':
      return 'tagsSection';
    default:
      return 'section';
  }
}

function getSectionCollapsibleState(scope: TreeContainerScope): 'expanded' | 'collapsed' {
  return scope === 'local' ? 'expanded' : 'collapsed';
}

function getSectionIconId(scope: TreeContainerScope): string {
  switch (scope) {
    case 'remote':
      return 'cloud';
    case 'remoteConfig':
      return 'repo';
    case 'stash':
      return 'archive';
    case 'worktree':
      return 'folder';
    case 'hook':
      return 'tools';
    default:
      return 'source-control';
  }
}

function getFolderContextValue(scope: TreeContainerScope): string {
  return `${scope}-folder`;
}

function getFolderIcon(
  folder: Extract<BranchTreeNode, { kind: 'folder' }>,
  currentBranchInfo?: BranchInfo
): TreeItemIconDescriptor {
  if (folderContainsActiveBranch(folder, currentBranchInfo)) {
    return {
      id: 'folder',
      colorId: 'gitDecoration.addedResourceForeground',
    };
  }

  return { id: 'folder' };
}

function folderContainsActiveBranch(
  folder: Extract<BranchTreeNode, { kind: 'folder' }>,
  currentBranchInfo?: BranchInfo
): boolean {
  const greenBranchName = getGreenBranchName(folder.scope, currentBranchInfo);

  for (const child of folder.children) {
    if (child.kind === 'branch') {
      if (
        (folder.scope === 'local' && child.info.isCurrent) ||
        (folder.scope === 'remote' && child.info.name === greenBranchName)
      ) {
        return true;
      }
    } else if (child.kind === 'remote') {
      if (folder.scope === 'remote' && child.info.name === greenBranchName) {
        return true;
      }
    } else if (child.kind === 'folder') {
      if (folderContainsActiveBranch(child, currentBranchInfo)) {
        return true;
      }
    }
  }

  return false;
}

function getGreenBranchName(scope: TreeContainerScope, currentBranchInfo?: BranchInfo): string | undefined {
  if (scope === 'local') {
    if (currentBranchInfo?.isCurrent) {
      return currentBranchInfo.name;
    }
    return undefined;
  }

  if (scope === 'remote' && currentBranchInfo?.scope === 'local' && currentBranchInfo.upstreamName) {
    return currentBranchInfo.upstreamName;
  }

  return undefined;
}

function resolveNodeType(info: BranchInfo): NodeType {
  switch (info.scope) {
    case 'stash':
      return 'stash';
    case 'hook':
      return 'hook';
    case 'worktree':
      return 'worktree';
    case 'tag':
      return 'tag';
    case 'remote':
      return info.remoteTrackingState === 'stale' ? 'staleRemoteBranch' : 'remoteBranch';
    default:
      if (info.upstreamMissing) {
        return 'missingUpstreamBranch';
      }
      return info.isCurrent ? 'currentBranch' : 'branch';
  }
}

function shouldShowSyncStatus(nodeType: NodeType): boolean {
  return nodeType === 'branch' || nodeType === 'currentBranch' || nodeType === 'missingUpstreamBranch';
}

function buildTreeItemLabel(
  label: string,
  nodeType: NodeType,
  isCurrent: boolean
): string {
  const isActiveRef =
    (nodeType === 'currentBranch' || nodeType === 'missingUpstreamBranch' || nodeType === 'worktree' || nodeType === 'tag') &&
    isCurrent;

  return isActiveRef ? `▶ ${label}` : label;
}

function getItemContextValue(nodeType: NodeType, branch: BranchInfo): string {
  let contextValue = resolveBaseContextValue(nodeType, branch);
  if (branch.isSyncing) {
    contextValue = resolveBusyContextValue(contextValue);
  } else {
    if (branch.isDeletionProtected) {
      contextValue = resolveProtectedContextValue(contextValue);
    }

    contextValue = resolveAheadContextValue(contextValue, branch);
  }

  contextValue = resolveSourceUpdateContextValue(contextValue, branch);

  return resolvePinnedContextValue(contextValue, branch.isPinned);
}

function resolvePinnedContextValue(
  contextValue: string,
  isPinned: boolean | undefined
): string {
  return isPinned ? `pinned:${contextValue}` : contextValue;
}

function resolveBaseContextValue(nodeType: NodeType, branch: BranchInfo): string {
  if (nodeType === 'hook') {
    return branch.hookEnabled === false
      ? `disabled${capitalizeHookSource(branch.hookSource)}Hook`
      : `${branch.hookSource ?? 'local'}Hook`;
  }

  if (nodeType === 'worktree') {
    return buildWorktreeContextValue(branch);
  }

  if (nodeType === 'missingUpstreamBranch') {
    return branch.isCurrent ? 'publishableCurrentBranch' : 'missingUpstreamBranch';
  }

  if ((nodeType === 'branch' || nodeType === 'currentBranch') && isPublishableBranch(branch)) {
    return branch.isCurrent ? 'publishableCurrentBranch' : 'publishableBranch';
  }

  if (nodeType === 'tag' && branch.isRemoteTag) {
    return 'tag:remote';
  }

  return nodeType;
}

function resolveBusyContextValue(contextValue: string): string {
  switch (contextValue) {
    case 'branch':
    case 'branch:ahead':
      return 'busyBranch';
    case 'currentBranch':
    case 'currentBranch:ahead':
      return 'busyCurrentBranch';
    case 'publishableBranch':
      return 'busyPublishableBranch';
    case 'publishableCurrentBranch':
      return 'busyPublishableCurrentBranch';
    case 'missingUpstreamBranch':
      return 'busyMissingUpstreamBranch';
    default:
      return contextValue;
  }
}

function resolveAheadContextValue(contextValue: string, branch: BranchInfo): string {
  if (!hasOutgoingLocalBranchChanges(branch)) {
    return contextValue;
  }

  switch (contextValue) {
    case 'branch':
    case 'currentBranch':
    case 'protectedBranch':
      return `${contextValue}:ahead`;
    default:
      return contextValue;
  }
}

function resolveProtectedContextValue(contextValue: string): string {
  switch (contextValue) {
    case 'branch':
      return 'protectedBranch';
    case 'publishableBranch':
      return 'protectedPublishableBranch';
    case 'missingUpstreamBranch':
      return 'protectedMissingUpstreamBranch';
    case 'remoteBranch':
      return 'protectedRemoteBranch';
    case 'staleRemoteBranch':
      return 'protectedStaleRemoteBranch';
    default:
      return contextValue;
  }
}

function resolveSourceUpdateContextValue(contextValue: string, branch: BranchInfo): string {
  if (!canUpdateFromSourceBranch(branch)) {
    return contextValue;
  }

  return `${contextValue}:sourceUpdate`;
}

function hasOutgoingLocalBranchChanges(branch: BranchInfo): boolean {
  return (
    (branch.scope ?? 'local') === 'local' &&
    Boolean(branch.upstreamName) &&
    !branch.upstreamMissing &&
    (branch.aheadCount ?? 0) > 0
  );
}

function isCurrentBranch(
  nodeType: NodeType,
  branch: BranchInfo,
  currentBranchInfo?: BranchInfo
): boolean {
  switch (nodeType) {
    case 'currentBranch':
      return true;
    case 'missingUpstreamBranch':
      return branch.isCurrent;
    case 'remoteBranch':
      return (
        currentBranchInfo?.scope === 'local' &&
        currentBranchInfo.upstreamName === branch.name &&
        !currentBranchInfo.upstreamMissing
      );
    case 'worktree':
      return branch.isCurrent;
    case 'tag':
      return branch.isCurrent;
    default:
      return false;
  }
}

function getItemIcon(
  nodeType: NodeType,
  branch?: BranchInfo,
  currentBranchInfo?: BranchInfo
): TreeItemIconDescriptor {
  const localSyncIcon = getLocalSyncIcon(branch);
  if (localSyncIcon) {
    return localSyncIcon;
  }

  if (branch?.isPinned) {
    if (isCurrentBranch(nodeType, branch, currentBranchInfo)) {
      return { resourcePath: 'star-current.svg' };
    }
    return { resourcePath: 'star.svg' };
  }

  switch (nodeType) {
    case 'currentBranch':
      // A fixed-color SVG (light/dark variants) instead of a ThemeIcon:
      // VS Code recolours codicons to the selection foreground when the
      // row is selected, which would wash the green checkout colour out.
      // File icons are rendered as images and keep their fill.
      return {
        lightResourcePath: 'branch-current-light.svg',
        darkResourcePath: 'branch-current-dark.svg',
      };
    case 'missingUpstreamBranch':
      return {
        id: 'git-branch',
        colorId: 'list.warningForeground',
      };
    case 'remoteBranch':
      if (
        currentBranchInfo?.scope === 'local' &&
        currentBranchInfo.upstreamName === branch?.name &&
        !currentBranchInfo.upstreamMissing
      ) {
        return {
          id: 'cloud',
          colorId: 'gitDecoration.addedResourceForeground',
        };
      }

      return { id: 'cloud' };
    case 'staleRemoteBranch':
      return {
        id: 'cloud',
        colorId: 'list.warningForeground',
      };
    case 'tag':
      return branch?.isCurrent
        ? {
            id: 'tag',
            colorId: 'gitDecoration.addedResourceForeground',
          }
        : { id: 'tag' };
    case 'stash':
      return { id: 'archive' };
    case 'hook':
      if (branch?.hookActive) {
        return {
          id: 'tools',
          colorId: 'gitDecoration.addedResourceForeground',
        };
      }

      if (branch?.hookEnabled) {
        return {
          id: 'tools',
          colorId: 'list.warningForeground',
        };
      }

      return {
        id: 'tools',
        colorId: 'disabledForeground',
      };
    case 'worktree':
      if (branch?.isCurrent) {
        return {
          id: 'folder',
          colorId: 'gitDecoration.addedResourceForeground',
        };
      }

      if (branch?.worktreePrunableReason) {
        return {
          id: 'folder',
          colorId: 'list.warningForeground',
        };
      }

      if (branch?.worktreeLockedReason) {
        return {
          id: 'lock',
          colorId: 'list.warningForeground',
        };
      }

      return { id: 'folder' };
    default:
      return { id: 'git-branch' };
  }
}

function getLocalSyncIcon(branch?: BranchInfo): TreeItemIconDescriptor | undefined {
  if (!branch || (branch.scope ?? 'local') !== 'local' || branch.upstreamMissing) {
    return undefined;
  }

  const aheadCount = branch.aheadCount ?? 0;
  const behindCount = branch.behindCount ?? 0;

  if (aheadCount > 0 && behindCount > 0) {
    return { resourcePath: 'branch-diverged.svg' };
  }

  if (behindCount > 0) {
    return { resourcePath: 'branch-incoming.svg' };
  }

  if (aheadCount > 0) {
    return { resourcePath: 'branch-outgoing.svg' };
  }

  return undefined;
}

function resolveActivationCommand(
  nodeType: NodeType,
  isCurrent: boolean
): string | undefined {
  if (nodeType === 'hook') {
    return 'gitBranchesPanel.activateHookItem';
  }

  if (nodeType === 'branch' || nodeType === 'missingUpstreamBranch') {
    return !isCurrent ? 'gitBranchesPanel.activateBranchItem' : undefined;
  }

  return undefined;
}

function capitalizeHookSource(source: BranchInfo['hookSource']): string {
  return source === 'shared' ? 'Shared' : 'Local';
}

function resolveHookStatusLabel(
  branch: Pick<BranchInfo, 'hookActive' | 'hookEnabled'>
): string {
  if (branch.hookActive) {
    return 'Active';
  }

  if (branch.hookEnabled) {
    return 'Inactive';
  }

  return 'Disabled';
}

function getHooksSectionContextValue(children: readonly BranchTreeNode[]): string {
  const state = summarizeHookChildren(children);

  if (state.hasEnabled && state.hasDisabled) {
    return 'hooksSection:hasEnabled:hasDisabled';
  }

  if (state.hasEnabled) {
    return 'hooksSection:hasEnabled';
  }

  if (state.hasDisabled) {
    return 'hooksSection:hasDisabled';
  }

  return 'hooksSection';
}

function summarizeHookChildren(
  children: readonly BranchTreeNode[]
): { hasEnabled: boolean; hasDisabled: boolean } {
  let hasEnabled = false;
  let hasDisabled = false;

  for (const child of children) {
    if (child.kind === 'branch') {
      if (child.info.scope !== 'hook') {
        continue;
      }

      if (child.info.hookEnabled) {
        hasEnabled = true;
      } else {
        hasDisabled = true;
      }
    } else if (child.kind === 'folder' || child.kind === 'section') {
      const nestedState = summarizeHookChildren(child.children);
      hasEnabled ||= nestedState.hasEnabled;
      hasDisabled ||= nestedState.hasDisabled;
    }

    if (hasEnabled && hasDisabled) {
      break;
    }
  }

  return {
    hasEnabled,
    hasDisabled,
  };
}

function summarizeRemoteUrl(remoteUrl: string): string {
  const normalizedRemoteUrl = remoteUrl.replace(/\.git$/iu, '');
  const sshLikeMatch = normalizedRemoteUrl.match(/^[^@]+@([^:]+):(.+)$/u);
  if (sshLikeMatch) {
    return `${sshLikeMatch[1]}/${sshLikeMatch[2]}`;
  }

  try {
    const parsedUrl = new URL(normalizedRemoteUrl);
    return `${parsedUrl.host}${parsedUrl.pathname}`;
  } catch {
    return normalizedRemoteUrl;
  }
}

function buildWorktreeContextValue(branch: BranchInfo): string {
  const baseContextValue = branch.isCurrent ? 'currentWorktree' : 'worktree';
  const stateSuffixes = [];

  if (branch.worktreeRef?.startsWith('detached at ')) {
    stateSuffixes.push('detached');
  }

  if (branch.worktreeLockedReason) {
    stateSuffixes.push('locked');
  }

  if (branch.worktreePrunableReason) {
    stateSuffixes.push('prunable');
  }

  return stateSuffixes.length > 0
    ? `${baseContextValue}:${stateSuffixes.join(':')}`
    : baseContextValue;
}
