const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');

function loadFresh(modulePath, mocks) {
  const originalLoad = Module._load;
  const resolvedModulePath = require.resolve(modulePath);
  delete require.cache[resolvedModulePath];
  // repositoryCommands delegates missing-upstream pruning to checkoutHooks;
  // reload it too so each test binds its own vscode/git mocks.
  delete require.cache[require.resolve('../out/commands/checkoutHooks.js')];

  Module._load = function mockLoad(request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(mocks, request)) {
      return mocks[request];
    }

    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    return require(modulePath);
  } finally {
    Module._load = originalLoad;
  }
}

function createVscodeState() {
  return {
    configurationValues: {},
    registeredCommands: {},
    executedCommands: [],
    infoMessages: [],
    warningMessages: [],
    warningResponses: [],
  };
}

function createVscodeMock(state) {
  return {
    commands: {
      registerCommand(name, callback) {
        state.registeredCommands[name] = callback;
        return { dispose() {} };
      },
      async executeCommand(command, ...args) {
        state.executedCommands.push({ command, args });
        return undefined;
      },
    },
    window: {
      async showInformationMessage(message) {
        state.infoMessages.push(message);
        return undefined;
      },
      async showWarningMessage(message, options, ...items) {
        state.warningMessages.push({ message, options, items });
        if (options && options.modal) {
          return state.warningResponses.shift();
        }

        return undefined;
      },
    },
    workspace: {
      getConfiguration(section) {
        assert.equal(section, 'gitBranchesPanel');

        return {
          get(key, defaultValue) {
            if (Object.prototype.hasOwnProperty.call(state.configurationValues, key)) {
              return state.configurationValues[key];
            }

            return defaultValue;
          },
        };
      },
    },
  };
}

function createCommandContext() {
  const state = {
    loadingTitles: [],
    successRefreshes: [],
    commandErrors: [],
    setActiveRepositoryCalls: [],
    refreshCalls: [],
    repositoryDescriptors: [
      {
        repoRoot: '/repo',
        label: 'repo',
      },
    ],
  };

  return {
    state,
    context: {
      provider: {
        async setActiveRepository(repoRoot) {
          state.setActiveRepositoryCalls.push(repoRoot);
          return true;
        },
        getRepositoryDescriptors() {
          return state.repositoryDescriptors;
        },
        getVisibleRepoRoots() {
          return state.repositoryDescriptors.map((repository) => repository.repoRoot);
        },
      },
      activationTracker: {},
      async runWithLoadingIndicator(title, operation) {
        state.loadingTitles.push(title);
        return operation();
      },
      async refresh(options = {}) {
        state.refreshCalls.push(options);
      },
      async requireRepoRoot(preferredRepoRoot) {
        return preferredRepoRoot ?? '/repo';
      },
      async requireCurrentBranch() {
        return undefined;
      },
      async showSuccessAndRefresh(message, options = {}) {
        state.successRefreshes.push({ message, options });
      },
      showCommandError(prefix, error) {
        state.commandErrors.push({
          prefix,
          message: error instanceof Error ? error.message : String(error),
        });
      },
    },
  };
}

function createRepositoryCommandsModule({ vscodeState, gitMock }) {
  const commandContext = createCommandContext();
  const repositoryCommands = loadFresh('../out/commands/repositoryCommands.js', {
    vscode: createVscodeMock(vscodeState),
    '../git': gitMock,
  });

  repositoryCommands.registerRepositoryCommands({ subscriptions: [] }, commandContext.context);

  return {
    commandContext,
  };
}

test('cleanRepository confirms, cleans the repository, and refreshes once', async () => {
  const vscodeState = createVscodeState();
  vscodeState.warningResponses.push('Clean Repository');
  const cleanCalls = [];

  const { commandContext } = createRepositoryCommandsModule({
    vscodeState,
    gitMock: {
      async cleanRepository(repoRoot) {
        cleanCalls.push(repoRoot);
      },
      async fetchAllRemotes() {},
      async fetchRemoteState() {},
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.cleanRepository']();

  assert.equal(vscodeState.warningMessages[0].options.modal, true);
  assert.match(vscodeState.warningMessages[0].message, /git clean -fdx/);
  assert.deepEqual(cleanCalls, ['/repo']);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: 'Removed untracked and ignored files from the repository.',
      options: { fetchRemoteState: false },
    },
  ]);
});

test('cleanRepository can target the clicked repository item directly', async () => {
  const vscodeState = createVscodeState();
  vscodeState.warningResponses.push('Clean Repository');
  const cleanCalls = [];

  const { commandContext } = createRepositoryCommandsModule({
    vscodeState,
    gitMock: {
      async cleanRepository(repoRoot) {
        cleanCalls.push(repoRoot);
      },
      async fetchAllRemotes() {},
      async fetchRemoteState() {},
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.cleanRepository']({
    nodeType: 'repository',
    repoRoot: '/repo-b',
  });

  assert.deepEqual(cleanCalls, ['/repo-b']);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: 'Removed untracked and ignored files from the repository.',
      options: { fetchRemoteState: false },
    },
  ]);
});

test('fetchAll fetches remotes and refreshes without pruning', async () => {
  const vscodeState = createVscodeState();
  const fetchCalls = [];

  const { commandContext } = createRepositoryCommandsModule({
    vscodeState,
    gitMock: {
      async cleanRepository() {},
      async fetchAllRemotes(repoRoot) {
        fetchCalls.push(repoRoot);
      },
      async fetchRemoteState() {},
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.fetchAll']();

  assert.deepEqual(fetchCalls, ['/repo']);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: 'Fetched all remotes and refreshed branch status.',
      options: { fetchRemoteState: false },
    },
  ]);
});

test('fetchAllPrune fetches remotes with pruning and refreshes once', async () => {
  const vscodeState = createVscodeState();
  const pruneCalls = [];

  const { commandContext } = createRepositoryCommandsModule({
    vscodeState,
    gitMock: {
      async cleanRepository() {},
      async fetchAllRemotes() {},
      async fetchRemoteState(repoRoot) {
        pruneCalls.push(repoRoot);
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.fetchAllPrune']();

  assert.deepEqual(pruneCalls, ['/repo']);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: 'Fetched all remotes, pruned deleted refs, and refreshed branch status.',
      options: { fetchRemoteState: false },
    },
  ]);
});

test('fetchAllPruneAndPruneMissingUpstreamBranches fetches, confirms, prunes stale local branches, and refreshes once', async () => {
  const vscodeState = createVscodeState();
  vscodeState.warningResponses.push('Prune');
  const fetchCalls = [];
  const deleteCalls = [];

  const { commandContext } = createRepositoryCommandsModule({
    vscodeState,
    gitMock: {
      async cleanRepository() {},
      async deleteBranch(repoRoot, branchName, force) {
        deleteCalls.push({ repoRoot, branchName, force });
      },
      async fetchAllRemotes() {},
      async fetchRemoteState(repoRoot) {
        fetchCalls.push(repoRoot);
      },
      async getBranches() {
        return [
          { name: 'feature/stale', isCurrent: false, upstreamMissing: true },
          { name: 'main', isCurrent: false, upstreamMissing: true },
        ];
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.fetchAllPruneAndPruneMissingUpstreamBranches']();

  assert.deepEqual(fetchCalls, ['/repo']);
  assert.deepEqual(deleteCalls, [
    {
      repoRoot: '/repo',
      branchName: 'feature/stale',
      force: true,
    },
  ]);
  assert.deepEqual(commandContext.state.refreshCalls, [{ fetchRemoteState: false }]);
  assert.equal(commandContext.state.loadingTitles.at(-1), 'Fetching, pruning, and pruning missing upstreams…');
  assert.match(vscodeState.warningMessages[0].message, /Prune 1 local branch with missing upstreams/);
  assert.equal(
    vscodeState.infoMessages.at(-1),
    'Fetched all remotes, pruned deleted refs, and pruned 1 local branch with missing upstreams. Skipped protected branch: main.'
  );
});

test('fetchAllPruneAndPruneMissingUpstreamBranches can target the clicked repository item directly', async () => {
  const vscodeState = createVscodeState();
  vscodeState.warningResponses.push('Prune');
  const fetchCalls = [];
  const deleteCalls = [];

  const { commandContext } = createRepositoryCommandsModule({
    vscodeState,
    gitMock: {
      async cleanRepository() {},
      async deleteBranch(repoRoot, branchName, force) {
        deleteCalls.push({ repoRoot, branchName, force });
      },
      async fetchAllRemotes() {},
      async fetchRemoteState(repoRoot) {
        fetchCalls.push(repoRoot);
      },
      async getBranches(repoRoot) {
        return repoRoot === '/repo-b'
          ? [{ name: 'feature/stale-b', isCurrent: false, upstreamMissing: true }]
          : [{ name: 'feature/stale-a', isCurrent: false, upstreamMissing: true }];
      },
    },
  });
  commandContext.state.repositoryDescriptors = [
    { repoRoot: '/repo-a', label: 'repo-a' },
    { repoRoot: '/repo-b', label: 'repo-b' },
  ];

  await vscodeState.registeredCommands['gitBranchesPanel.fetchAllPruneAndPruneMissingUpstreamBranches']({
    nodeType: 'repository',
    repoRoot: '/repo-b',
  });

  assert.deepEqual(fetchCalls, ['/repo-b']);
  assert.deepEqual(deleteCalls, [
    { repoRoot: '/repo-b', branchName: 'feature/stale-b', force: true },
  ]);
  assert.deepEqual(commandContext.state.refreshCalls, [{ fetchRemoteState: false }]);
});

test('fetchAll can target the clicked repository item directly', async () => {
  const vscodeState = createVscodeState();
  const fetchCalls = [];

  const { commandContext } = createRepositoryCommandsModule({
    vscodeState,
    gitMock: {
      async cleanRepository() {},
      async fetchAllRemotes(repoRoot) {
        fetchCalls.push(repoRoot);
      },
      async fetchRemoteState() {},
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.fetchAll']({
    nodeType: 'repository',
    repoRoot: '/repo-b',
  });

  assert.deepEqual(fetchCalls, ['/repo-b']);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: 'Fetched all remotes and refreshed branch status.',
      options: { fetchRemoteState: false },
    },
  ]);
});

test('fetchAllRepositories fetches every repository and refreshes once', async () => {
  const vscodeState = createVscodeState();
  const fetchCalls = [];

  const { commandContext } = createRepositoryCommandsModule({
    vscodeState,
    gitMock: {
      async cleanRepository() {},
      async fetchAllRemotes(repoRoot) {
        fetchCalls.push(repoRoot);
      },
      async fetchRemoteState() {},
    },
  });
  commandContext.state.repositoryDescriptors = [
    { repoRoot: '/repo-a', label: 'repo-a' },
    { repoRoot: '/repo-b', label: 'repo-b' },
  ];

  await vscodeState.registeredCommands['gitBranchesPanel.fetchAllRepositories']();

  assert.deepEqual(fetchCalls, ['/repo-a', '/repo-b']);
  assert.deepEqual(commandContext.state.loadingTitles, ['Fetching all repositories…']);
  assert.deepEqual(commandContext.state.refreshCalls, [{ fetchRemoteState: false }]);
  assert.deepEqual(vscodeState.infoMessages.at(-1), 'Fetched all remotes in every repository.');
});

test('fetchAllRepositories reports partial failures without claiming every repository succeeded', async () => {
  const vscodeState = createVscodeState();
  const fetchCalls = [];

  const { commandContext } = createRepositoryCommandsModule({
    vscodeState,
    gitMock: {
      async cleanRepository() {},
      async fetchAllRemotes(repoRoot) {
        fetchCalls.push(repoRoot);
        if (repoRoot === '/repo-b') {
          throw new Error('network is grumpy');
        }
      },
      async fetchRemoteState() {},
    },
  });
  commandContext.state.repositoryDescriptors = [
    { repoRoot: '/repo-a', label: 'repo-a' },
    { repoRoot: '/repo-b', label: 'repo-b' },
  ];

  await vscodeState.registeredCommands['gitBranchesPanel.fetchAllRepositories']();

  assert.deepEqual(fetchCalls, ['/repo-a', '/repo-b']);
  assert.deepEqual(commandContext.state.refreshCalls, [{ fetchRemoteState: false }]);
  assert.equal(
    vscodeState.warningMessages.at(-1).message,
    'Fetched remotes for 1 of 2 repositories. Failed: repo-b (network is grumpy).'
  );
});

test('fetchAllRepositoriesPrune prunes every repository and refreshes once', async () => {
  const vscodeState = createVscodeState();
  const pruneCalls = [];

  const { commandContext } = createRepositoryCommandsModule({
    vscodeState,
    gitMock: {
      async cleanRepository() {},
      async fetchAllRemotes() {},
      async fetchRemoteState(repoRoot) {
        pruneCalls.push(repoRoot);
      },
    },
  });
  commandContext.state.repositoryDescriptors = [
    { repoRoot: '/repo-a', label: 'repo-a' },
    { repoRoot: '/repo-b', label: 'repo-b' },
  ];

  await vscodeState.registeredCommands['gitBranchesPanel.fetchAllRepositoriesPrune']();

  assert.deepEqual(pruneCalls, ['/repo-a', '/repo-b']);
  assert.deepEqual(commandContext.state.refreshCalls, [{ fetchRemoteState: false }]);
  assert.deepEqual(
    vscodeState.infoMessages.at(-1),
    'Fetched all remotes with pruning in every repository.'
  );
});

test('fetchAllPruneAndPruneMissingUpstreamBranches processes all visible repositories when grouped', async () => {
  const vscodeState = createVscodeState();
  vscodeState.warningResponses.push('Prune');
  const fetchCalls = [];
  const deleteCalls = [];

  const { commandContext } = createRepositoryCommandsModule({
    vscodeState,
    gitMock: {
      async cleanRepository() {},
      async deleteBranch(repoRoot, branchName, force) {
        deleteCalls.push({ repoRoot, branchName, force });
      },
      async fetchAllRemotes() {},
      async fetchRemoteState(repoRoot) {
        fetchCalls.push(repoRoot);
      },
      async getBranches(repoRoot) {
        if (repoRoot === '/repo-a') {
          return [{ name: 'feature/stale-a', isCurrent: false, upstreamMissing: true }];
        }

        return [{ name: 'feature/stale-b', isCurrent: false, upstreamMissing: true }];
      },
    },
  });
  commandContext.state.repositoryDescriptors = [
    { repoRoot: '/repo-a', label: 'repo-a' },
    { repoRoot: '/repo-b', label: 'repo-b' },
  ];

  await vscodeState.registeredCommands['gitBranchesPanel.fetchAllPruneAndPruneMissingUpstreamBranches']();

  assert.deepEqual(fetchCalls, ['/repo-a', '/repo-b']);
  assert.deepEqual(deleteCalls, [
    { repoRoot: '/repo-a', branchName: 'feature/stale-a', force: true },
    { repoRoot: '/repo-b', branchName: 'feature/stale-b', force: true },
  ]);
  assert.deepEqual(commandContext.state.refreshCalls, [{ fetchRemoteState: false }]);
  assert.equal(
    commandContext.state.loadingTitles.at(-1),
    'Fetching, pruning, and pruning missing upstreams across repositories…'
  );
  assert.match(vscodeState.warningMessages[0].message, /across 2 repositories/);
  assert.equal(
    vscodeState.infoMessages.at(-1),
    'Fetched all remotes with pruning in 2 repositories and pruned 2 local branches with missing upstreams.'
  );
});

test('openSettings opens the extension settings query', async () => {
  const vscodeState = createVscodeState();

  createRepositoryCommandsModule({
    vscodeState,
    gitMock: {
      async cleanRepository() {},
      async fetchAllRemotes() {},
      async fetchRemoteState() {},
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.openSettings']();

  assert.deepEqual(vscodeState.executedCommands, [
    {
      command: 'workbench.action.openSettings',
      args: ['@ext:karolis-mauragas.git-branches-panel'],
    },
  ]);
});

test('selectRepository can activate the repository from a repository tree item directly', async () => {
  const vscodeState = createVscodeState();

  const { commandContext } = createRepositoryCommandsModule({
    vscodeState,
    gitMock: {
      async cleanRepository() {},
      async fetchAllRemotes() {},
      async fetchRemoteState() {},
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.selectRepository']({
    nodeType: 'repository',
    repoRoot: '/repo',
    label: 'repo',
  });

  assert.deepEqual(commandContext.state.setActiveRepositoryCalls, ['/repo']);
  assert.deepEqual(vscodeState.infoMessages, ["Selected repository 'repo'."]);
});
