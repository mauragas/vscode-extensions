const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

const packageJson = JSON.parse(
  readFileSync(join(__dirname, '..', 'package.json'), 'utf8')
);

function getCommand(commandId) {
  return packageJson.contributes.commands.find((command) => command.command === commandId);
}

function hasViewItemMenu(commandId, predicate) {
  return packageJson.contributes.menus['view/item/context'].some(
    (item) => item.command === commandId && predicate(item)
  );
}

function getViewItemMenus(commandId) {
  return packageJson.contributes.menus['view/item/context'].filter(
    (item) => item.command === commandId
  );
}

function hasViewTitleMenu(commandId, predicate = () => true) {
  return packageJson.contributes.menus['view/title'].some(
    (item) => item.command === commandId && predicate(item)
  );
}

function getToolbarViewTitleMenus(commandId, scope, actionId, predicate = () => true) {
  return packageJson.contributes.menus['view/title'].filter(
    (item) =>
      item.command === commandId &&
      item.when.includes(`gitBranchesPanel.toolbar.${scope}.slot`) &&
      item.when.includes(`== '${actionId}'`) &&
      predicate(item)
  );
}

function hasToolbarViewTitleMenu(commandId, scope, actionId, predicate = () => true) {
  return getToolbarViewTitleMenus(commandId, scope, actionId, predicate).length > 0;
}

function getToolbarSlot(item, scope) {
  const slotMatch = item.when.match(
    new RegExp(`gitBranchesPanel\\.toolbar\\.${scope}\\.slot(\\d+) ==`)
  );
  return slotMatch ? Number(slotMatch[1]) : undefined;
}

function getInlineViewItemContextCommands() {
  return [...new Set(
    packageJson.contributes.menus['view/item/context']
      .filter((item) => typeof item.group === 'string' && item.group.startsWith('inline@'))
      .map((item) => item.command)
  )];
}

function getKeybindings(commandId) {
  return (packageJson.contributes.keybindings ?? []).filter(
    (keybinding) => keybinding.command === commandId
  );
}

test('package manifest exposes the 2.5.2 multi-repo, source-update, search, remote-host, history, remote-management, worktree, tag, and advanced-branch contributions', () => {
  assert.equal(packageJson.version, '2.5.2');

  const expectedCommands = [
    ['gitBranchesPanel.selectRepository', 'Select Active Repository'],
    ['gitBranchesPanel.focusActiveEditorRepository', 'Focus Repository from Active Editor'],
    ['gitBranchesPanel.findRef', 'Find Ref...'],
    ['gitBranchesPanel.setFilter', 'Set Filter...'],
    ['gitBranchesPanel.clearFilter', 'Clear Filter'],
    ['gitBranchesPanel.toggleShowOnlyPinned', 'Toggle Show Only Pinned'],
    ['gitBranchesPanel.showNeedsAttention', 'Show Needs Attention'],
    ['gitBranchesPanel.fetchAllRepositories', 'Fetch All Repositories'],
    ['gitBranchesPanel.fetchAllRepositoriesPrune', 'Fetch All Repositories (Prune)'],
    ['gitBranchesPanel.syncAllRepositoriesBranches', 'Sync All Repositories Branches'],
    ['gitBranchesPanel.pullAllRepositoriesChanges', 'Pull All Repositories Changes'],
    ['gitBranchesPanel.updateBranchFromSource', 'Update from Source Branch'],
    ['gitBranchesPanel.pullBranchChanges', 'Pull Branch Changes'],
    ['gitBranchesPanel.pushBranchChanges', 'Push Branch Changes'],
    ['gitBranchesPanel.showAllRepositoriesActions', 'More Actions'],
    ['gitBranchesPanel.showRepositoryActions', 'More Actions'],
    ['gitBranchesPanel.openBranchOnRemote', 'Open Branch on Remote'],
    ['gitBranchesPanel.openComparePage', 'Open Compare Page'],
    ['gitBranchesPanel.createPullRequest', 'Create Pull Request'],
    ['gitBranchesPanel.copyBranchUrl', 'Copy Branch URL'],
    ['gitBranchesPanel.copyCompareUrl', 'Copy Compare URL'],
    ['gitBranchesPanel.compareWithUpstream', 'Compare with Upstream'],
    ['gitBranchesPanel.compareTwoRefs', 'Compare Two Refs...'],
    ['gitBranchesPanel.showBranchCommits', 'Show Branch Commits'],
    ['gitBranchesPanel.showRefHistory', 'Show Ref History'],
    ['gitBranchesPanel.openChangedFilesForRef', 'Open Changed Files for Ref'],
    ['gitBranchesPanel.addRemote', 'Add Remote...'],
    ['gitBranchesPanel.fetchRemote', 'Fetch Remote'],
    ['gitBranchesPanel.fetchRemotePrune', 'Fetch Remote (Prune)'],
    ['gitBranchesPanel.fetchAllPruneAndPruneMissingUpstreamBranches', 'Fetch All (Prune) and Prune Missing Upstreams'],
    ['gitBranchesPanel.copyRemoteFetchUrl', 'Copy Fetch URL'],
    ['gitBranchesPanel.copyRemotePushUrl', 'Copy Push URL'],
    ['gitBranchesPanel.openRemoteHomepage', 'Open Remote Homepage'],
    ['gitBranchesPanel.renameRemote', 'Rename Remote...'],
    ['gitBranchesPanel.setRemoteFetchUrl', 'Set Fetch URL...'],
    ['gitBranchesPanel.setRemotePushUrl', 'Set Push URL...'],
    ['gitBranchesPanel.removeRemote', 'Remove Remote'],
    ['gitBranchesPanel.pruneWorktrees', 'Prune Worktrees...'],
    ['gitBranchesPanel.lockWorktree', 'Lock Worktree...'],
    ['gitBranchesPanel.unlockWorktree', 'Unlock Worktree'],
    ['gitBranchesPanel.copyWorktreeRef', 'Copy Worktree Ref'],
    ['gitBranchesPanel.openWorktreeInTerminal', 'Open Worktree in Terminal'],
    ['gitBranchesPanel.pushTag', 'Push Tag'],
    ['gitBranchesPanel.mergeTagIntoCurrent', 'Merge Tag into Current Branch'],
    ['gitBranchesPanel.deleteRemoteTag', 'Delete Remote Tag'],
    ['gitBranchesPanel.compareTagWithCurrent', 'Compare Tag with Current Branch'],
    ['gitBranchesPanel.showTagDetails', 'Show Tag Details'],
    ['gitBranchesPanel.copyTagTargetSha', 'Copy Tag Target SHA'],
    ['gitBranchesPanel.showAdvancedBranchOperations', 'Advanced Branch Operations...'],
    ['gitBranchesPanel.rebaseCurrentOntoSelected', 'Rebase Current onto Selected'],
    ['gitBranchesPanel.rebaseSelectedOntoCurrent', 'Rebase Selected onto Current'],
    ['gitBranchesPanel.squashMergeIntoCurrent', 'Squash Merge into Current'],
    ['gitBranchesPanel.resetCurrentToSelected', 'Reset Current to Selected...'],
    ['gitBranchesPanel.forcePushWithLease', 'Force Push with Lease'],
  ];

  for (const [commandId, title] of expectedCommands) {
    assert.equal(getCommand(commandId)?.title, title, `Command '${commandId}' should be contributed.`);
  }

  assert.equal(getCommand('gitBranchesPanel.findRef').icon, '$(search)');
  assert.equal(getCommand('gitBranchesPanel.openComparePage').icon, '$(link-external)');
  assert.equal(getCommand('gitBranchesPanel.addRemote').icon, '$(add)');
  assert.equal(getCommand('gitBranchesPanel.fetchAllRepositories').icon, '$(repo-fetch)');
  assert.equal(getCommand('gitBranchesPanel.fetchAllRepositoriesPrune').icon, '$(clear-all)');
  assert.equal(getCommand('gitBranchesPanel.fetchAllPruneAndPruneMissingUpstreamBranches').icon, '$(trash)');
  assert.equal(getCommand('gitBranchesPanel.syncAllRepositoriesBranches').icon, '$(sync)');
  assert.equal(getCommand('gitBranchesPanel.pullAllRepositoriesChanges').icon, '$(repo-pull)');
  assert.equal(getCommand('gitBranchesPanel.updateBranchFromSource').icon, '$(git-merge)');
  assert.equal(getCommand('gitBranchesPanel.pullBranchChanges').icon, '$(repo-pull)');
  assert.equal(getCommand('gitBranchesPanel.pushBranchChanges').icon, '$(repo-push)');
  assert.equal(getCommand('gitBranchesPanel.showAllRepositoriesActions').icon, '$(ellipsis)');
  assert.equal(getCommand('gitBranchesPanel.showRepositoryActions').icon, '$(ellipsis)');
  assert.equal(getCommand('gitBranchesPanel.pruneWorktrees').icon, '$(clear-all)');
  assert.equal(getCommand('gitBranchesPanel.lockWorktree').icon, '$(lock)');
  assert.equal(getCommand('gitBranchesPanel.unlockWorktree').icon, '$(unlock)');
  assert.equal(getCommand('gitBranchesPanel.openWorktreeInTerminal').icon, '$(terminal)');
  assert.equal(getCommand('gitBranchesPanel.pushTag').icon, '$(cloud-upload)');
  assert.equal(getCommand('gitBranchesPanel.mergeTagIntoCurrent').icon, '$(git-merge)');
  assert.equal(getCommand('gitBranchesPanel.showAdvancedBranchOperations').icon, '$(tools)');
  assert.equal(getCommand('gitBranchesPanel.resetCurrentToSelected').icon, '$(discard)');
  assert.equal(getCommand('gitBranchesPanel.forcePushWithLease').icon, '$(cloud-upload)');

  const renameSelectedBranchKeybindings = getKeybindings('gitBranchesPanel.renameSelectedBranch');
  assert.equal(renameSelectedBranchKeybindings.length, 2);
  assert.deepEqual(
    renameSelectedBranchKeybindings.map((keybinding) => ({
      key: keybinding.key,
      args: keybinding.args,
      when: keybinding.when,
    })),
    [
      {
        key: 'f2',
        args: 'gitBranchesPanel',
        when: 'listFocus && focusedView == gitBranchesPanel && gitBranchesPanel.branchesViewSelectedItemCanRenameBranch',
      },
      {
        key: 'f2',
        args: 'gitBranchesSCM',
        when: 'listFocus && focusedView == gitBranchesSCM && gitBranchesPanel.scmViewSelectedItemCanRenameBranch',
      },
    ]
  );

  const settings = packageJson.contributes.configuration.properties;
  assert.equal(settings['gitBranchesPanel.multiRepository.mode'].default, 'auto');
  assert.equal(settings['gitBranchesPanel.multiRepository.followActiveEditor'].default, false);
  assert.equal(settings['gitBranchesPanel.sections.local.visible'].default, true);
  assert.equal(settings['gitBranchesPanel.sections.remote.visible'].default, true);
  assert.equal(settings['gitBranchesPanel.sections.remotes.visible'].default, false);
  assert.equal(settings['gitBranchesPanel.sections.stash.visible'].default, true);
  assert.equal(settings['gitBranchesPanel.sections.worktree.visible'].default, true);
  assert.equal(settings['gitBranchesPanel.sections.hooks.visible'].default, true);
  assert.equal(settings['gitBranchesPanel.sections.tags.visible'].default, true);
  assert.equal(settings['gitBranchesPanel.showRemotesSection'].default, false);
  assert.match(settings['gitBranchesPanel.showRemotesSection'].description, /Deprecated/i);
  assert.equal(settings['gitBranchesPanel.tags.defaultType'].default, 'annotated');
  assert.deepEqual(settings['gitBranchesPanel.tags.defaultType'].enum, [
    'lightweight',
    'annotated',
    'signedAnnotated',
  ]);
  assert.equal(settings['gitBranchesPanel.tags.pushAfterCreate'].default, false);
  assert.equal(settings['gitBranchesPanel.tags.requireMessageForAnnotated'].default, true);
  assert.equal(settings['gitBranchesPanel.branchContextMenu.showRebaseCurrentOntoSelected'].default, false);
  assert.equal(settings['gitBranchesPanel.branchContextMenu.showRebaseSelectedOntoCurrent'].default, false);
  assert.equal(settings['gitBranchesPanel.branchContextMenu.showSquashMergeIntoCurrent'].default, false);
  assert.equal(settings['gitBranchesPanel.branchContextMenu.showResetCurrentToSelected'].default, false);
  assert.equal(settings['gitBranchesPanel.branchContextMenu.showForcePushWithLease'].default, false);
  assert.equal(settings['gitBranchesPanel.toolbar.showPullAllRepositoriesChanges'].default, true);
  assert.equal(settings['gitBranchesPanel.search.includeHooks'].default, false);
  assert.equal(settings['gitBranchesPanel.search.maxResults'].default, 200);
  assert.equal(settings['gitBranchesPanel.search.autoLoadAllSections'].default, true);
  assert.equal(settings['gitBranchesPanel.remoteHosting.preferredRemote'].default, '');
  assert.equal(settings['gitBranchesPanel.remoteHosting.compareBase'].default, 'defaultBranch');
  assert.deepEqual(settings['gitBranchesPanel.remoteHosting.compareBase'].enum, [
    'defaultBranch',
    'upstream',
    'currentBranch',
  ]);
  assert.deepEqual(settings['gitBranchesPanel.remoteHosting.customProviders'].default, []);
  assert.equal(settings['gitBranchesPanel.history.maxCommits'].default, 50);
  assert.equal(settings['gitBranchesPanel.history.includeMerges'].default, true);
  assert.equal(settings['gitBranchesPanel.advanced.enableForcePushWithLease'].default, true);
  assert.equal(settings['gitBranchesPanel.advanced.defaultResetMode'].default, 'mixed');
  assert.deepEqual(settings['gitBranchesPanel.advanced.defaultResetMode'].enum, [
    'soft',
    'mixed',
    'hard',
  ]);
  assert.equal(settings['gitBranchesPanel.advanced.allowNonCurrentBranchRebase'].default, true);
  assert.equal(settings['gitBranchesPanel.advanced.rebaseAutostash'].default, true);
  assert.equal(settings['gitBranchesPanel.checkout.beforeCheckoutAction'].default, 'none');
  assert.deepEqual(settings['gitBranchesPanel.checkout.beforeCheckoutAction'].enum, [
    'none',
    'fetchSelectedBranch',
    'fetchAllBranches',
    'fetchAllAndPruneBranches',
    'pullSelectedBranch',
    'fetchAllAndPruneBranchesAndPullSelectedBranch',
  ]);
  assert.equal(
    settings['gitBranchesPanel.checkout.afterCheckoutPruneMissingUpstreamBranches'].default,
    false
  );
  assert.deepEqual(
    settings['gitBranchesPanel.toolbar.singleRepository.quickActions'].items.enum,
    [
      'newBranch',
      'stashSilently',
      'findRef',
      'currentBranchAction',
      'pullAllLocalBranches',
      'pullAllRepositoriesChanges',
      'fetchAll',
      'fetchAllPrune',
      'refresh',
      'selectRepository',
      'clearFilter',
      'advancedActions',
      'settings',
    ]
  );
  assert.deepEqual(settings['gitBranchesPanel.toolbar.singleRepository.quickActions'].default, [
    'findRef',
    'pullAllLocalBranches',
    'fetchAllPrune',
    'refresh',
    'advancedActions',
    'settings',
  ]);
  assert.deepEqual(settings['gitBranchesPanel.toolbar.multiRepository.quickActions'].default, [
    'findRef',
    'currentBranchAction',
    'pullAllRepositoriesChanges',
    'fetchAllPrune',
    'refresh',
    'advancedActions',
    'settings',
  ]);

  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.newBranch',
      'singleRepository',
      'newBranch'
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.newBranch',
      'multiRepository',
      'newBranch',
      (item) => item.when.includes('!gitBranchesPanel.groupedRepositories')
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.selectRepository',
      'multiRepository',
      'selectRepository',
      (item) => item.when.includes('!gitBranchesPanel.groupedRepositories')
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.branchActionInProgress',
      'singleRepository',
      'currentBranchAction',
      (item) => item.when.includes('gitBranchesPanel.operationInProgress')
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.branchActionInProgress',
      'multiRepository',
      'currentBranchAction',
      (item) => item.when.includes('gitBranchesPanel.operationInProgress')
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.syncAllRepositoriesBranches',
      'multiRepository',
      'currentBranchAction',
      (item) =>
        item.when.includes('gitBranchesPanel.groupedRepositories') &&
        item.when.includes('!gitBranchesPanel.operationInProgress')
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.syncCurrentBranch',
      'singleRepository',
      'currentBranchAction',
      (item) => item.when.includes('!gitBranchesPanel.operationInProgress')
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.syncCurrentBranch',
      'multiRepository',
      'currentBranchAction',
      (item) => item.when.includes('!gitBranchesPanel.groupedRepositories')
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.publishCurrentBranch',
      'singleRepository',
      'currentBranchAction',
      (item) => item.when.includes('!gitBranchesPanel.operationInProgress')
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.pullAllLocalBranches',
      'singleRepository',
      'pullAllLocalBranches'
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.pullAllLocalBranches',
      'multiRepository',
      'pullAllLocalBranches',
      (item) => item.when.includes('!gitBranchesPanel.groupedRepositories')
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.pullAllLocalBranches',
      'multiRepository',
      'pullAllRepositoriesChanges',
      (item) => item.when.includes('!gitBranchesPanel.groupedRepositories')
    )
  );
  const adaptivePullToolbarEntries = getToolbarViewTitleMenus(
    'gitBranchesPanel.pullAllLocalBranches',
    'multiRepository',
    'pullAllRepositoriesChanges',
    (item) => item.when.includes('!gitBranchesPanel.groupedRepositories')
  );
  assert.deepEqual(
    adaptivePullToolbarEntries
      .map((item) => getToolbarSlot(item, 'multiRepository'))
      .sort((left, right) => left - right),
    Array.from({ length: 13 }, (_, index) => index + 1)
  );
  for (const item of adaptivePullToolbarEntries) {
    const slot = getToolbarSlot(item, 'multiRepository');
    assert.notEqual(slot, undefined);
    assert.equal(item.group, `navigation@${slot}`);
  }
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.pullAllRepositoriesChanges',
      'multiRepository',
      'pullAllRepositoriesChanges',
      (item) => item.when.includes('gitBranchesPanel.groupedRepositories')
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.fetchAll',
      'singleRepository',
      'fetchAll'
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.fetchAllRepositories',
      'multiRepository',
      'fetchAll',
      (item) => item.when.includes('gitBranchesPanel.groupedRepositories')
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.fetchAllPrune',
      'singleRepository',
      'fetchAllPrune'
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.fetchAllPruneAndPruneMissingUpstreamBranches',
      'singleRepository',
      'fetchAllPrune'
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.fetchAllRepositoriesPrune',
      'multiRepository',
      'fetchAllPrune',
      (item) => item.when.includes('gitBranchesPanel.groupedRepositories')
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.fetchAllPruneAndPruneMissingUpstreamBranches',
      'multiRepository',
      'fetchAllPrune'
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.findRef',
      'singleRepository',
      'findRef'
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.findRef',
      'multiRepository',
      'findRef'
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.showAdvancedActions',
      'singleRepository',
      'advancedActions'
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.showAdvancedActions',
      'multiRepository',
      'advancedActions',
      (item) => item.when.includes('!gitBranchesPanel.groupedRepositories')
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.showAllRepositoriesActions',
      'multiRepository',
      'advancedActions',
      (item) => item.when.includes('gitBranchesPanel.groupedRepositories')
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.clearFilter',
      'singleRepository',
      'clearFilter',
      (item) => item.when.includes('gitBranchesPanel.filterActive')
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.clearFilter',
      'multiRepository',
      'clearFilter',
      (item) => item.when.includes('gitBranchesPanel.filterActive')
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.openSettings',
      'singleRepository',
      'settings'
    )
  );
  assert.ok(
    hasToolbarViewTitleMenu(
      'gitBranchesPanel.openSettings',
      'multiRepository',
      'settings'
    )
  );

  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.pruneWorktrees',
      (item) => item.when === 'viewItem == worktreeSection' && item.group === 'inline@2'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.addRemote',
      (item) => item.when === 'viewItem == remotesSection' && item.group === 'inline@1'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.newBranch',
      (item) =>
        item.when === 'viewItem =~ /^(?:activeRepository|repository)(?::(?:busyCurrentBranch|publishableCurrentBranch))?$/' &&
        item.group === 'inline@1'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.publishCurrentBranch',
      (item) => item.when === 'viewItem =~ /^(?:activeRepository|repository):publishableCurrentBranch$/' && item.group === 'inline@2'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.syncCurrentBranch',
      (item) => item.when === 'viewItem == repository || viewItem == activeRepository' && item.group === 'inline@2'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.branchActionInProgress',
      (item) =>
        item.when === 'viewItem =~ /^(?:pinned:)?(?:busyBranch|busyCurrentBranch|busyPublishableBranch|busyPublishableCurrentBranch|busyMissingUpstreamBranch)(?::sourceUpdate)?$/' &&
        item.group === 'inline@1'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.newBranchFromSelectedAndCheckout',
      (item) =>
        item.when === 'viewItem =~ /^(?:pinned:)?(?:(?:branch|currentBranch|protectedBranch)(?::ahead)?(?::sourceUpdate)?|(?:publishableBranch|publishableCurrentBranch|missingUpstreamBranch|protectedPublishableBranch|protectedMissingUpstreamBranch)(?::sourceUpdate)?|remoteBranch|staleRemoteBranch|protectedRemoteBranch|protectedStaleRemoteBranch)$/' &&
        item.group === 'inline@1'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.syncBranch',
      (item) =>
        item.when === 'viewItem =~ /^(?:pinned:)?(?:branch|currentBranch|protectedBranch)(?::ahead)?(?::sourceUpdate)?$/' &&
        item.group === 'inline@2'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.pullBranchChanges',
      (item) =>
        item.when === 'viewItem =~ /^(?:pinned:)?(?:branch|currentBranch|protectedBranch)(?::ahead)?(?::sourceUpdate)?$/' &&
        item.group === 'inline@2.5'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.pushBranchChanges',
      (item) =>
        item.when === 'viewItem =~ /^(?:pinned:)?(?:branch|currentBranch|protectedBranch):ahead(?::sourceUpdate)?$/' &&
        item.group === 'inline@2.6'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.publishBranch',
      (item) =>
        item.when === 'viewItem =~ /^(?:pinned:)?(?:publishableBranch|publishableCurrentBranch|missingUpstreamBranch|protectedPublishableBranch|protectedMissingUpstreamBranch)(?::sourceUpdate)?$/' &&
        item.group === 'inline@2'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.checkout',
      (item) =>
        item.when === 'viewItem =~ /^(?:pinned:)?(?:(?:branch|protectedBranch)(?::ahead)?(?::sourceUpdate)?|(?:publishableBranch|missingUpstreamBranch|protectedPublishableBranch|protectedMissingUpstreamBranch)(?::sourceUpdate)?|remoteBranch|staleRemoteBranch|protectedRemoteBranch|protectedStaleRemoteBranch)$/' &&
        item.group === 'inline@3'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.pinItem',
      (item) =>
        item.when === '(view == gitBranchesPanel || view == gitBranchesSCM) && viewItem =~ /^(?:(?:branch|currentBranch|protectedBranch)(?::ahead)?(?::sourceUpdate)?|(?:publishableBranch|publishableCurrentBranch|missingUpstreamBranch|protectedPublishableBranch|protectedMissingUpstreamBranch)(?::sourceUpdate)?|remoteBranch|staleRemoteBranch|protectedRemoteBranch|protectedStaleRemoteBranch|tag(?::remote)?|stash|(?:worktree|currentWorktree)(?::(?:detached|locked|prunable))*)$/' &&
        item.group === 'inline@4'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.unpinItem',
      (item) =>
        item.when === '(view == gitBranchesPanel || view == gitBranchesSCM) && viewItem =~ /^pinned:(?:(?:branch|currentBranch|protectedBranch)(?::ahead)?(?::sourceUpdate)?|(?:publishableBranch|publishableCurrentBranch|missingUpstreamBranch|protectedPublishableBranch|protectedMissingUpstreamBranch)(?::sourceUpdate)?|remoteBranch|staleRemoteBranch|protectedRemoteBranch|protectedStaleRemoteBranch|tag(?::remote)?|stash|(?:worktree|currentWorktree)(?::(?:detached|locked|prunable))*)$/' &&
        item.group === 'inline@4'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.deleteBranch',
      (item) =>
        item.when === 'viewItem =~ /^(?:pinned:)?(?:branch(?::ahead)?(?::sourceUpdate)?|publishableBranch(?::sourceUpdate)?|missingUpstreamBranch(?::sourceUpdate)?)$/' &&
        item.group === 'inline@5'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.fetchAllPrune',
      (item) => item.when === 'viewItem =~ /^(?:activeRepository|repository)(?::(?:busyCurrentBranch|publishableCurrentBranch))?$/' && item.group === 'inline@3'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.fetchAllPruneAndPruneMissingUpstreamBranches',
      (item) => item.when === 'viewItem =~ /^(?:activeRepository|repository)(?::(?:busyCurrentBranch|publishableCurrentBranch))?$/' && item.group === 'inline@3.5'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.showRepositoryActions',
      (item) => item.when === 'viewItem =~ /^(?:activeRepository|repository)(?::(?:busyCurrentBranch|publishableCurrentBranch))?$/' && item.group === 'inline@4'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.pushTag',
      (item) => item.when === 'viewItem == tag || viewItem == pinned:tag' && item.group === 'inline@2'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.fetchRemote',
      (item) => item.when === 'viewItem == remoteConfig' && item.group === 'inline@1'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.fetchRemotePrune',
      (item) => item.when === 'viewItem == remoteConfig' && item.group === 'inline@2'
    )
  );

  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.openWorktree',
      (item) =>
        item.when === 'viewItem =~ /^(?:pinned:)?(?:worktree|currentWorktree)(?::(?:detached|locked|prunable))*$/' &&
        item.group === '1_worktree@1'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.openWorktreeInTerminal',
      (item) =>
        item.when === 'viewItem =~ /^(?:pinned:)?(?:worktree|currentWorktree)(?::(?:detached|locked|prunable))*$/' &&
        item.group === '1_worktree@3.5'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.copyWorktreeRef',
      (item) =>
        item.when === 'viewItem =~ /^(?:pinned:)?(?:worktree|currentWorktree)(?::(?:detached|locked|prunable))*$/' &&
        item.group === '1_worktree@4.5'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.lockWorktree',
      (item) =>
        item.when === 'viewItem =~ /^(?:pinned:)?worktree(?::detached)?$/' &&
        item.group === '1_worktree@5.5'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.unlockWorktree',
      (item) =>
        item.when === 'viewItem =~ /^(?:pinned:)?worktree(?::detached)?(?::locked)(?::prunable)?$/' &&
        item.group === '1_worktree@5.6'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.pruneWorktrees',
      (item) =>
        item.when === 'viewItem =~ /^(?:pinned:)?worktree(?::detached)?(?::locked)?(?::prunable)$/' &&
        item.group === '1_worktree@5.7'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.openRemoteHomepage',
      (item) => item.when === 'viewItem == remoteConfig' && item.group === '1_remoteConfig@3'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.newBranch',
      (item) =>
        item.when === 'viewItem =~ /^(?:activeRepository|repository)(?::(?:busyCurrentBranch|publishableCurrentBranch))?$/' &&
        item.group === '1_repository@1'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.publishCurrentBranch',
      (item) => item.when === 'viewItem =~ /^(?:activeRepository|repository):publishableCurrentBranch$/' && item.group === '1_repository@2'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.syncCurrentBranch',
      (item) => item.when === 'viewItem == repository || viewItem == activeRepository' && item.group === '1_repository@2'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.fetchAllPrune',
      (item) => item.when === 'viewItem =~ /^(?:activeRepository|repository)(?::(?:busyCurrentBranch|publishableCurrentBranch))?$/' && item.group === '1_repository@3'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.fetchAllPruneAndPruneMissingUpstreamBranches',
      (item) => item.when === 'viewItem =~ /^(?:activeRepository|repository)(?::(?:busyCurrentBranch|publishableCurrentBranch))?$/' && item.group === '1_repository@3.5'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.showRepositoryActions',
      (item) =>
        item.when === 'viewItem =~ /^(?:activeRepository|repository)(?::(?:busyCurrentBranch|publishableCurrentBranch))?$/' &&
        item.group === '1_repository@4'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.openBranchOnRemote',
      (item) =>
        item.when ===
          'viewItem =~ /^(?:pinned:)?(?:(?:branch|currentBranch|protectedBranch)(?::ahead)?(?::sourceUpdate)?|remoteBranch|protectedRemoteBranch)$/' &&
        item.group === '1_remoteHosting@1'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.compareWithUpstream',
      (item) =>
        item.when ===
          'viewItem =~ /^(?:pinned:)?(?:branch|currentBranch|protectedBranch)(?::ahead)?(?::sourceUpdate)?$/' &&
        item.group === '1_history@1'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.showBranchCommits',
      (item) =>
        item.when ===
          'viewItem =~ /^(?:pinned:)?(?:(?:branch|currentBranch|protectedBranch)(?::ahead)?(?::sourceUpdate)?|(?:publishableBranch|publishableCurrentBranch|missingUpstreamBranch|protectedPublishableBranch|protectedMissingUpstreamBranch)(?::sourceUpdate)?|remoteBranch|staleRemoteBranch|protectedRemoteBranch|protectedStaleRemoteBranch)$/' &&
        item.group === '1_history@2'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.openChangedFilesForRef',
      (item) =>
        item.when ===
          'viewItem =~ /^(?:pinned:)?(?:(?:branch|currentBranch|protectedBranch)(?::ahead)?(?::sourceUpdate)?|(?:publishableBranch|publishableCurrentBranch|missingUpstreamBranch|protectedPublishableBranch|protectedMissingUpstreamBranch)(?::sourceUpdate)?|remoteBranch|staleRemoteBranch|protectedRemoteBranch|protectedStaleRemoteBranch)$/' &&
        item.group === '1_history@3'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.rebaseCurrentOntoSelected',
      (item) =>
        item.when ===
          'config.gitBranchesPanel.branchContextMenu.showRebaseCurrentOntoSelected && viewItem =~ /^(?:pinned:)?(?:(?:branch|protectedBranch)(?::ahead)?(?::sourceUpdate)?|(?:publishableBranch|missingUpstreamBranch|protectedPublishableBranch|protectedMissingUpstreamBranch)(?::sourceUpdate)?|remoteBranch|staleRemoteBranch|protectedRemoteBranch|protectedStaleRemoteBranch)$/' &&
        item.group === '2_advanced@1'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.rebaseSelectedOntoCurrent',
      (item) =>
        item.when ===
          'config.gitBranchesPanel.branchContextMenu.showRebaseSelectedOntoCurrent && viewItem =~ /^(?:pinned:)?(?:(?:branch|protectedBranch)(?::ahead)?(?::sourceUpdate)?|(?:publishableBranch|missingUpstreamBranch|protectedPublishableBranch|protectedMissingUpstreamBranch)(?::sourceUpdate)?)$/' &&
        item.group === '2_advanced@2'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.squashMergeIntoCurrent',
      (item) =>
        item.when ===
          'config.gitBranchesPanel.branchContextMenu.showSquashMergeIntoCurrent && viewItem =~ /^(?:pinned:)?(?:(?:branch|protectedBranch)(?::ahead)?(?::sourceUpdate)?|(?:publishableBranch|missingUpstreamBranch|protectedPublishableBranch|protectedMissingUpstreamBranch)(?::sourceUpdate)?|remoteBranch|staleRemoteBranch|protectedRemoteBranch|protectedStaleRemoteBranch)$/' &&
        item.group === '2_advanced@3'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.resetCurrentToSelected',
      (item) =>
        item.when ===
          'config.gitBranchesPanel.branchContextMenu.showResetCurrentToSelected && viewItem =~ /^(?:pinned:)?(?:(?:branch|protectedBranch)(?::ahead)?(?::sourceUpdate)?|(?:publishableBranch|missingUpstreamBranch|protectedPublishableBranch|protectedMissingUpstreamBranch)(?::sourceUpdate)?|remoteBranch|staleRemoteBranch|protectedRemoteBranch|protectedStaleRemoteBranch)$/' &&
        item.group === '2_advanced@4'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.forcePushWithLease',
      (item) =>
        item.when ===
          'config.gitBranchesPanel.branchContextMenu.showForcePushWithLease && viewItem =~ /^(?:pinned:)?(?:branch|currentBranch|protectedBranch)(?::ahead)?(?::sourceUpdate)?$/' &&
        item.group === '2_advanced@5'
    )
  );
  assert.equal(
    hasViewItemMenu('gitBranchesPanel.showAdvancedBranchOperations', () => true),
    false
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.compareTagWithCurrent',
      (item) =>
        item.when ===
          'viewItem == tag || viewItem == pinned:tag || viewItem == tag:remote || viewItem == pinned:tag:remote' &&
        item.group === '1_tag@2.7'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.showBranchActions',
      (item) =>
        item.when ===
          'viewItem =~ /^(?:pinned:)?(?:(?:branch|currentBranch|protectedBranch)(?::ahead)?(?::sourceUpdate)?|(?:publishableBranch|publishableCurrentBranch|missingUpstreamBranch|protectedPublishableBranch|protectedMissingUpstreamBranch)(?::sourceUpdate)?|remoteBranch|staleRemoteBranch|protectedRemoteBranch|protectedStaleRemoteBranch)$/' &&
        item.group === '2_more@1'
    )
  );
  const exactSourceBranchMenuCommands = [
    ['gitBranchesPanel.openBranchOnRemote', '1_remoteHosting@1'],
    ['gitBranchesPanel.openComparePage', '1_remoteHosting@2'],
    ['gitBranchesPanel.createPullRequest', '1_remoteHosting@3'],
    ['gitBranchesPanel.copyBranchUrl', '1_remoteHosting@4'],
    ['gitBranchesPanel.copyCompareUrl', '1_remoteHosting@5'],
    ['gitBranchesPanel.compareWithUpstream', '1_history@1'],
    ['gitBranchesPanel.showBranchCommits', '1_history@2'],
    ['gitBranchesPanel.openChangedFilesForRef', '1_history@3'],
    ['gitBranchesPanel.showBranchActions', '2_more@1'],
  ];
  for (const [commandId, group] of exactSourceBranchMenuCommands) {
    assert.ok(
      hasViewItemMenu(
        commandId,
        (item) =>
          item.group === group &&
          item.when.includes('sourceUpdate')
      ),
      `${commandId} should stay visible for exact-source branch rows that carry the :sourceUpdate context.`
    );
  }
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.updateBranchFromSource',
      (item) =>
        item.when ===
          'viewItem =~ /^(?:pinned:)?(?:branch(?:\\:.+)?|currentBranch(?:\\:.+)?|publishableBranch|publishableCurrentBranch(?:\\:.+)?|missingUpstreamBranch|protectedBranch(?:\\:.+)?|protectedPublishableBranch|protectedMissingUpstreamBranch|busyBranch|busyCurrentBranch|busyPublishableBranch|busyPublishableCurrentBranch|busyMissingUpstreamBranch):sourceUpdate$/' &&
        item.group === '1_branchSource@1'
    )
  );
  const updateBranchFromSourceViewItemMenus = getViewItemMenus(
    'gitBranchesPanel.updateBranchFromSource'
  );
  assert.equal(updateBranchFromSourceViewItemMenus.length, 1);
  assert.ok(
    updateBranchFromSourceViewItemMenus.every((item) => item.when.includes(':sourceUpdate')),
    'Update from Source Branch should only be contributed for rows that carry the :sourceUpdate context.'
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.publishBranch',
      (item) =>
        item.when ===
          'viewItem =~ /^(?:pinned:)?(?:publishableBranch|publishableCurrentBranch|missingUpstreamBranch|protectedPublishableBranch|protectedMissingUpstreamBranch):sourceUpdate$/' &&
        item.group === '1_branchKnownSource@1'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.checkout',
      (item) =>
        item.when ===
          'viewItem =~ /^(?:pinned:)?(?:branch|currentBranch|publishableBranch|publishableCurrentBranch|missingUpstreamBranch|protectedBranch|protectedPublishableBranch|protectedMissingUpstreamBranch):sourceUpdate$/' &&
        item.group === '1_branchKnownSource@2'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.copyBranchName',
      (item) =>
        item.when ===
          'viewItem =~ /^(?:pinned:)?(?:branch|currentBranch|publishableBranch|publishableCurrentBranch|missingUpstreamBranch|protectedBranch|protectedPublishableBranch|protectedMissingUpstreamBranch):sourceUpdate$/' &&
        item.group === '1_branchKnownSource@8'
    )
  );
  const missingUpstreamKnownSourceCommands = [
    ['gitBranchesPanel.publishBranch', '1_branchKnownSource@1'],
    ['gitBranchesPanel.checkout', '1_branchKnownSource@2'],
    ['gitBranchesPanel.newBranchFromSelected', '1_branchKnownSource@3'],
    ['gitBranchesPanel.newBranchFromSelectedAndCheckout', '1_branchKnownSource@4'],
    ['gitBranchesPanel.createWorktreeFromRef', '1_branchKnownSource@5'],
    ['gitBranchesPanel.renameBranch', '1_branchKnownSource@6'],
    ['gitBranchesPanel.createTag', '1_branchKnownSource@7'],
    ['gitBranchesPanel.copyBranchName', '1_branchKnownSource@8'],
    ['gitBranchesPanel.compareBranchWithCurrent', '1_branchKnownSource@9'],
    ['gitBranchesPanel.mergeIntoCurrent', '1_branchKnownSource@10'],
    ['gitBranchesPanel.cherryPickIntoCurrent', '1_branchKnownSource@11'],
  ];
  for (const [commandId, group] of missingUpstreamKnownSourceCommands) {
    assert.ok(
      hasViewItemMenu(
        commandId,
        (item) =>
          item.group === group &&
          item.when.includes('missingUpstreamBranch') &&
          item.when.includes('protectedMissingUpstreamBranch') &&
          item.when.includes(':sourceUpdate$/')
      ),
      `${commandId} should stay available for missing-upstream branches with exact source metadata.`
    );
  }
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.deleteBranch',
      (item) =>
        item.when ===
          'viewItem =~ /^(?:pinned:)?(?:branch|publishableBranch|missingUpstreamBranch):sourceUpdate$/' &&
        item.group === '1_branchKnownSource@12'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.showTagDetails',
      (item) =>
        item.when ===
          'viewItem == tag || viewItem == pinned:tag || viewItem == tag:remote || viewItem == pinned:tag:remote' &&
        item.group === '1_tag@2.8'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.copyTagTargetSha',
      (item) =>
        item.when ===
          'viewItem == tag || viewItem == pinned:tag || viewItem == tag:remote || viewItem == pinned:tag:remote' &&
        item.group === '1_tag@2.9'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.deleteRemoteTag',
      (item) => item.when === 'viewItem == tag:remote || viewItem == pinned:tag:remote' && item.group === '2_tag@1.5'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.mergeTagIntoCurrent',
      (item) =>
        item.when ===
          'viewItem == tag || viewItem == pinned:tag || viewItem == tag:remote || viewItem == pinned:tag:remote' &&
        item.group === '1_tag@1.9'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.setRemoteFetchUrl',
      (item) => item.when === 'viewItem == remoteConfig' && item.group === '1_remoteConfig@7'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.setRemotePushUrl',
      (item) => item.when === 'viewItem == remoteConfig' && item.group === '1_remoteConfig@8'
    )
  );
  assert.ok(
    hasViewItemMenu(
      'gitBranchesPanel.removeRemote',
      (item) => item.when === 'viewItem == remoteConfig' && item.group === '2_remoteConfig@1'
    )
  );

  const inlineCommandIds = getInlineViewItemContextCommands();
  assert.ok(!inlineCommandIds.includes('gitBranchesPanel.updateBranchFromSource'));
  for (const commandId of inlineCommandIds) {
    const command = getCommand(commandId);
    assert.ok(command, `Inline command '${commandId}' must be contributed.`);
    assert.ok(command.icon, `Inline command '${commandId}' must define an icon.`);
  }
});
