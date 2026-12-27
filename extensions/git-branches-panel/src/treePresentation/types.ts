import type { BranchTreeNode, TreeContainerScope } from '../branchModel/types';

export type NodeType =
  | 'repository'
  | 'section'
  | 'folder'
  | 'remoteConfig'
  | 'branch'
  | 'currentBranch'
  | 'missingUpstreamBranch'
  | 'remoteBranch'
  | 'staleRemoteBranch'
  | 'tag'
  | 'stash'
  | 'hook'
  | 'worktree'
  | 'emptySectionItem';

export type TreeItemCollapsibleKind = 'expanded' | 'collapsed' | 'none';
export type TreeContainerNode = Extract<BranchTreeNode, { kind: 'repository' | 'section' | 'folder' }>;

export interface TreeItemIconDescriptor {
  id?: string;
  colorId?: string;
  resourcePath?: string;
  lightResourcePath?: string;
  darkResourcePath?: string;
}

export interface TreeItemCommandDescriptor {
  command: string;
  title: string;
}

export interface TreeItemPresentation {
  nodeType: NodeType;
  label: string;
  id: string;
  contextValue: string;
  collapsibleState: TreeItemCollapsibleKind;
  icon: TreeItemIconDescriptor;
  description?: string;
  tooltip?: string;
  containerKey?: string;
  containerPath?: string;
  containerScope?: TreeContainerScope;
  branchName?: string;
  command?: TreeItemCommandDescriptor;
}
