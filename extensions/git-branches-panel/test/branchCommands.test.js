const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');

function loadFresh(modulePath, mocks) {
  const originalLoad = Module._load;
  const resolvedModulePath = require.resolve(modulePath);
  delete require.cache[resolvedModulePath];
  // branchCommands delegates checkout hooks to checkoutHooks;
  // reload it too so each test binds its own vscode/git mocks.
  delete require.cache[require.resolve('../out/commands/checkoutHooks.js')];
  // branchCommands delegates add-remote prompts to remoteCommands;
  // reload it too so each test binds its own vscode/git mocks.
  delete require.cache[require.resolve('../out/commands/remoteCommands.js')];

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
    configurationValues: {
      normalizeNewBranchNames: false,
    },
    registeredCommands: {},
    executedCommands: [],
    inputBoxRequests: [],
    inputBoxResponse: undefined,
    infoMessages: [],
    infoSelector: undefined,
    quickPickRequests: [],
    quickPickSelector: undefined,
    warningMessages: [],
    warningSelector: undefined,
    warningResponses: [],
    errorMessages: [],
    errorSelector: undefined,
  };
}

function createVscodeMock(state) {
  return {
    authentication: {
      async getSession() {
        return undefined;
      },
    },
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
    env: {
      clipboard: {
        async writeText() {},
      },
    },
    extensions: {
      getExtension() {
        return undefined;
      },
    },
    workspace: {
      getConfiguration(section) {
        return {
          get(key, defaultValue) {
            if (
              section === 'gitBranchesPanel' &&
              Object.prototype.hasOwnProperty.call(state.configurationValues, key)
            ) {
              return state.configurationValues[key];
            }

            return defaultValue;
          },
        };
      },
    },
    Uri: {
      file(value) {
        return { fsPath: value, path: value };
      },
      from(value) {
        return value;
      },
    },
    window: {
      async showInputBox(options) {
        state.inputBoxRequests.push(options);
        return state.inputBoxResponse;
      },
      async showQuickPick(items, options) {
        state.quickPickRequests.push({ items, options });
        return typeof state.quickPickSelector === 'function'
          ? state.quickPickSelector(items, options)
          : undefined;
      },
      async showInformationMessage(message, ...items) {
        state.infoMessages.push(message);
        return typeof state.infoSelector === 'function'
          ? state.infoSelector(message, items)
          : undefined;
      },
      async showWarningMessage(message, options, ...items) {
        state.warningMessages.push({ message, options, items });
        if (typeof state.warningSelector === 'function') {
          return state.warningSelector(message, options, items);
        }

        if (options && options.modal) {
          return state.warningResponses.shift();
        }

        return undefined;
      },
      async showErrorMessage(message, ...items) {
        state.errorMessages.push({ message, items });
        return typeof state.errorSelector === 'function'
          ? state.errorSelector(message, items)
          : undefined;
      },
    },
  };
}

function createCommandContext() {
  const state = {
    currentBranch: {
      name: 'main',
      isCurrent: true,
      scope: 'local',
    },
    selectedItemsByViewId: new Map(),
    selectedItemRequests: [],
    loadingTitles: [],
    refreshCalls: [],
    successRefreshes: [],
    commandErrors: [],
    revealedBranches: [],
  };

  return {
    state,
    context: {
      provider: {
        async withBusyBranch(_repoRoot, _branchName, operation) {
          return operation();
        },
        getCurrentBranch() {
          return state.currentBranch;
        },
        getSelectedItem(viewId) {
          state.selectedItemRequests.push(viewId);
          return state.selectedItemsByViewId.get(viewId);
        },
        async revealBranch(repoRoot, branchName, options) {
          state.revealedBranches.push({ repoRoot, branchName, options });
          return true;
        },
      },
      activationTracker: {
        shouldCheckout() {
          return false;
        },
        reset() {},
      },
      async runWithLoadingIndicator(title, operation) {
        state.loadingTitles.push(title);
        return operation();
      },
      async refresh(options = {}) {
        state.refreshCalls.push(options);
      },
      async requireRepoRoot() {
        return '/repo';
      },
      async requireCurrentBranch() {
        return state.currentBranch;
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

function createBranchCommandsModule({
  vscodeState,
  gitMock,
  gitSharedMock = {
    async runGit() {
      return { stdout: '', stderr: '' };
    },
  },
  validateSpy,
  validateImpl = () => undefined,
  sanitizeSpy = [],
  sanitizeImpl = (value) => value.trim(),
  normalizeSpy = [],
  normalizeImpl = (value) => value.trim(),
}) {
  const commandContext = createCommandContext();
  const conflictRecoveryMock = {
    looksLikeCheckoutConflictError(error) {
      return /would be overwritten/i.test(String(error));
    },
    async discardLocalChanges(repoRoot) {
      await gitSharedMock.runGit(repoRoot, ['reset', '--hard', 'HEAD']);
      await gitSharedMock.runGit(repoRoot, ['clean', '-fd']);
    },
    async promptForConflictRecoveryAction({ branchName, operationDescription, discardActionLabel }) {
      const action = await createVscodeMock(vscodeState).window.showWarningMessage(
        `${operationDescription} '${branchName}' is blocked by local changes that would be overwritten. This will discard local changes with git reset --hard and git clean -fd if you choose to continue. What would you like to do?`,
        { modal: true },
        'Create a new branch',
        discardActionLabel,
        'Cancel'
      );

      if (action === 'Create a new branch') {
        return 'createBranch';
      }

      if (action === discardActionLabel) {
        return 'discardAndRetry';
      }

      return 'cancel';
    },
    async promptForRecoveryBranchName({ prompt }) {
      const value = await createVscodeMock(vscodeState).window.showInputBox({
        prompt,
        placeHolder: 'feature/my-feature or hotfix/bug-123',
      });

      return typeof value === 'string' ? value.trim() : undefined;
    },
  };
  const gitMockWithDefaults = {
    async getBranches() {
      return [];
    },
    async getRemoteDetails() {
      return [
        { name: 'origin', fetchUrl: 'https://example.com/repo.git', pushUrl: 'https://example.com/repo.git' },
      ];
    },
    async readGitConfig() {
      return null;
    },
    ...gitMock,
  };
  const branchCommands = loadFresh('../out/commands/branchCommands.js', {
    vscode: createVscodeMock(vscodeState),
    '../errorUtils': {
      getErrorMessage(error) {
        return error instanceof Error ? error.message : String(error);
      },
    },
    '../extensionHelpers': {
      buildCurrentBranchAlreadyCheckedOutMessage(branchName) {
        return `Already on '${branchName}'.`;
      },
      buildRemoteBranchCheckoutMessage() {
        return 'remote';
      },
      buildSyncResultMessage() {
        return 'sync';
      },
      looksLikeMergeSafetyError() {
        return false;
      },
      sanitizeNewBranchName(value) {
        sanitizeSpy.push(value);
        return sanitizeImpl(value);
      },
      normalizeBranchName(value) {
        normalizeSpy.push(value);
        return normalizeImpl(value);
      },
      validateBranchName() {
        return undefined;
      },
      validateNewBranchNameInput(value, currentName, options) {
        validateSpy.push({ value, currentName, options });
        return validateImpl(value, currentName, options);
      },
    },
    '../git': gitMockWithDefaults,
    '../git/shared': gitSharedMock,
    './conflictRecovery': conflictRecoveryMock,
    '../treeProvider': {
      BranchTreeItem: class BranchTreeItem {},
    },
    './shared': {
      NO_CURRENT_BRANCH_MESSAGE: 'No current branch',
      getConfiguredPreferredRemoteName() {
        const value = vscodeState.configurationValues['remoteHosting.preferredRemote'];
        return typeof value === 'string' && value.trim() ? value.trim() : undefined;
      },
    },
  });

  branchCommands.registerBranchDomainCommands({ subscriptions: [] }, commandContext.context);

  return {
    commandContext,
  };
}

test('newBranch sanitizes the entered branch name when normalization is disabled', async () => {
  const vscodeState = createVscodeState();
  vscodeState.inputBoxResponse = ' - Feature / Hello--- World - ';
  const validateSpy = [];
  const sanitizeSpy = [];
  const normalizeSpy = [];
  const createBranchCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy,
    sanitizeSpy,
    sanitizeImpl() {
      return 'Feature/Hello---World';
    },
    normalizeSpy,
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch(repoRoot, branchName, options) {
        createBranchCalls.push({ repoRoot, branchName, options });
      },
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.newBranch']();

  assert.equal(await vscodeState.inputBoxRequests[0].validateInput('anything at all'), undefined);
  assert.deepEqual(validateSpy, [
    {
      value: 'anything at all',
      currentName: undefined,
      options: { normalize: false },
    },
  ]);
  assert.deepEqual(sanitizeSpy, [' - Feature / Hello--- World - ']);
  assert.deepEqual(normalizeSpy, []);
  assert.deepEqual(createBranchCalls, [
    {
      repoRoot: '/repo',
      branchName: 'Feature/Hello---World',
      options: { sourceRef: 'refs/heads/main' },
    },
  ]);
  assert.deepEqual(vscodeState.errorMessages, []);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: "Created and switched to 'Feature/Hello---World'.",
      options: {},
    },
  ]);
  assert.deepEqual(commandContext.state.revealedBranches, [
    {
      repoRoot: '/repo',
      branchName: 'Feature/Hello---World',
      options: { clearFilter: true },
    },
  ]);
});

test('newBranch normalizes the created branch name when the setting is enabled', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues.normalizeNewBranchNames = true;
  vscodeState.inputBoxResponse = ' - Feature / Hello--- World - ';
  const validateSpy = [];
  const sanitizeSpy = [];
  const normalizeSpy = [];
  const createBranchCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy,
    sanitizeSpy,
    normalizeSpy,
    normalizeImpl() {
      return 'feature/hello-world';
    },
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch(repoRoot, branchName, options) {
        createBranchCalls.push({ repoRoot, branchName, options });
      },
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.newBranch']();

  assert.equal(await vscodeState.inputBoxRequests[0].validateInput('anything at all'), undefined);
  assert.deepEqual(validateSpy, [
    {
      value: 'anything at all',
      currentName: undefined,
      options: { normalize: true },
    },
  ]);
  assert.deepEqual(sanitizeSpy, []);
  assert.deepEqual(normalizeSpy, [' - Feature / Hello--- World - ']);
  assert.deepEqual(createBranchCalls, [
    {
      repoRoot: '/repo',
      branchName: 'feature/hello-world',
      options: { sourceRef: 'refs/heads/main' },
    },
  ]);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: "Created and switched to 'feature/hello-world'.",
      options: {},
    },
  ]);
});

test('newBranch prefills the selected configured branch prefix before creating the branch', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues.newBranchPrefixes = ['feature', 'bugfix', 'hotfix'];
  vscodeState.quickPickSelector = (items) => items.find((item) => item.prefix === 'bugfix');
  vscodeState.inputBoxResponse = ' bugfix/issue 123 ';
  const createBranchCalls = [];

  createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    sanitizeSpy: [],
    sanitizeImpl() {
      return 'bugfix/issue-123';
    },
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch(repoRoot, branchName, options) {
        createBranchCalls.push({ repoRoot, branchName, options });
      },
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.newBranch']();

  assert.equal(vscodeState.quickPickRequests.length, 1);
  assert.equal(vscodeState.inputBoxRequests[0].value, 'bugfix/');
  assert.deepEqual(vscodeState.inputBoxRequests[0].valueSelection, [7, 7]);
  assert.deepEqual(createBranchCalls, [
    {
      repoRoot: '/repo',
      branchName: 'bugfix/issue-123',
      options: { sourceRef: 'refs/heads/main' },
    },
  ]);
});

test('newBranchFromSelected creates a branch from a local branch without checkout', async () => {
  const vscodeState = createVscodeState();
  vscodeState.inputBoxResponse = ' feature/child name?? ';
  const validateSpy = [];
  const sanitizeSpy = [];
  const normalizeSpy = [];
  const createBranchFromRefCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy,
    sanitizeSpy,
    sanitizeImpl() {
      return 'feature/child-name';
    },
    normalizeSpy,
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef(repoRoot, branchName, startPoint, options) {
        createBranchFromRefCalls.push({ repoRoot, branchName, startPoint, options });
      },
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.newBranchFromSelected']({
    nodeType: 'branch',
    branchName: 'feature/source',
    repoRoot: '/repo',
  });

  assert.match(vscodeState.inputBoxRequests[0].prompt, /feature\/source/);
  assert.equal(await vscodeState.inputBoxRequests[0].validateInput('anything at all'), undefined);
  assert.deepEqual(validateSpy, [
    {
      value: 'anything at all',
      currentName: 'feature/source',
      options: { normalize: false },
    },
  ]);
  assert.deepEqual(sanitizeSpy, [' feature/child name?? ']);
  assert.deepEqual(normalizeSpy, []);
  assert.deepEqual(createBranchFromRefCalls, [
    {
      repoRoot: '/repo',
      branchName: 'feature/child-name',
      startPoint: 'feature/source',
      options: { checkout: false, sourceRef: 'refs/heads/feature/source' },
    },
  ]);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: "Created branch 'feature/child-name' from 'feature/source'.",
      options: { fetchRemoteState: false },
    },
  ]);
  assert.deepEqual(commandContext.state.revealedBranches, [
    {
      repoRoot: '/repo',
      branchName: 'feature/child-name',
      options: { clearFilter: true },
    },
  ]);
});

test('newBranchFromSelectedAndCheckout creates and checks out a branch from a remote branch', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues.normalizeNewBranchNames = true;
  vscodeState.inputBoxResponse = ' - Feature / Hello--- World - ';
  const validateSpy = [];
  const sanitizeSpy = [];
  const normalizeSpy = [];
  const createBranchFromRefCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy,
    sanitizeSpy,
    normalizeSpy,
    normalizeImpl() {
      return 'feature/hello-world';
    },
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef(repoRoot, branchName, startPoint, options) {
        createBranchFromRefCalls.push({ repoRoot, branchName, startPoint, options });
      },
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.newBranchFromSelectedAndCheckout']({
    nodeType: 'remoteBranch',
    branchName: 'origin/feature/source',
    repoRoot: '/repo',
  });

  assert.equal(await vscodeState.inputBoxRequests[0].validateInput('anything at all'), undefined);
  assert.deepEqual(validateSpy, [
    {
      value: 'anything at all',
      currentName: undefined,
      options: { normalize: true },
    },
  ]);
  assert.deepEqual(sanitizeSpy, []);
  assert.deepEqual(normalizeSpy, [' - Feature / Hello--- World - ']);
  assert.deepEqual(createBranchFromRefCalls, [
    {
      repoRoot: '/repo',
      branchName: 'feature/hello-world',
      startPoint: 'origin/feature/source',
      options: { checkout: true, sourceRef: 'refs/remotes/origin/feature/source' },
    },
  ]);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: "Created and switched to 'feature/hello-world' from 'origin/feature/source'.",
      options: { fetchRemoteState: false },
    },
  ]);
  assert.deepEqual(commandContext.state.revealedBranches, [
    {
      repoRoot: '/repo',
      branchName: 'feature/hello-world',
      options: { clearFilter: true },
    },
  ]);
});

test('newBranchFromSelected stores tag refs as refs/tags source metadata', async () => {
  const vscodeState = createVscodeState();
  vscodeState.inputBoxResponse = ' feature/from-tag ';
  const createBranchFromRefCalls = [];

  createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    sanitizeSpy: [],
    sanitizeImpl() {
      return 'feature/from-tag';
    },
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef(repoRoot, branchName, startPoint, options) {
        createBranchFromRefCalls.push({ repoRoot, branchName, startPoint, options });
      },
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.newBranchFromSelected']({
    nodeType: 'tag',
    branchName: '2.3.0',
    repoRoot: '/repo',
  });

  assert.deepEqual(createBranchFromRefCalls, [
    {
      repoRoot: '/repo',
      branchName: 'feature/from-tag',
      startPoint: '2.3.0',
      options: { checkout: false, sourceRef: 'refs/tags/2.3.0' },
    },
  ]);
});

test('newBranch stops when sanitization removes every valid branch-name character', async () => {
  const vscodeState = createVscodeState();
  vscodeState.inputBoxResponse = ' ??? ';
  const validateSpy = [];
  const sanitizeSpy = [];
  const normalizeSpy = [];
  const createBranchCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy,
    validateImpl() {
      return 'Branch name must include at least one valid character.';
    },
    sanitizeSpy,
    sanitizeImpl() {
      return '';
    },
    normalizeSpy,
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch(repoRoot, branchName) {
        createBranchCalls.push({ repoRoot, branchName });
      },
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.newBranch']();

  assert.equal(
    await vscodeState.inputBoxRequests[0].validateInput(' ??? '),
    'Branch name must include at least one valid character.'
  );
  assert.deepEqual(validateSpy, [
    {
      value: ' ??? ',
      currentName: undefined,
      options: { normalize: false },
    },
  ]);
  assert.deepEqual(sanitizeSpy, [' ??? ']);
  assert.deepEqual(normalizeSpy, []);
  assert.deepEqual(createBranchCalls, []);
  assert.deepEqual(commandContext.state.successRefreshes, []);
});

test('publishBranch pushes the selected branch and refreshes remote state', async () => {
  const vscodeState = createVscodeState();
  const validateSpy = [];
  const pushBranchCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy,
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch(repoRoot, branchName) {
        pushBranchCalls.push({ repoRoot, branchName });
        return {
          branchName,
          upstreamName: `origin/${branchName}`,
          didPull: false,
          didPush: true,
          publishedUpstream: true,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return { branchName: 'main', upstreamName: 'origin/main', didPull: false, didPush: false, publishedUpstream: false };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.publishBranch']({
    nodeType: 'branch',
    branchName: 'feature/offline',
    repoRoot: '/repo',
  });

  assert.deepEqual(validateSpy, []);
  assert.deepEqual(pushBranchCalls, [{ repoRoot: '/repo', branchName: 'feature/offline' }]);
  assert.deepEqual(commandContext.state.loadingTitles, ["Publishing 'feature/offline'…"]);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: 'sync',
      options: { fetchRemoteState: true, forceFetchRemoteState: true },
    },
  ]);
});

test('publishBranch adds a remote up front and then publishes when the repository has no remotes', async () => {
  const vscodeState = createVscodeState();
  vscodeState.warningResponses = ['Add Remote…'];
  vscodeState.inputBoxResponse = 'origin';
  const pushBranchCalls = [];
  const addRemoteCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async addRemote(repoRoot, remoteName, remoteUrl) {
        addRemoteCalls.push({ repoRoot, remoteName, remoteUrl });
      },
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async getRemoteDetails() {
        return [];
      },
      async getRemotes() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch(repoRoot, branchName, options) {
        pushBranchCalls.push({ repoRoot, branchName, options });
        return {
          branchName,
          upstreamName: `origin/${branchName}`,
          didPull: false,
          didPush: true,
          publishedUpstream: true,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return { branchName: 'main', upstreamName: 'origin/main', didPull: false, didPush: false, publishedUpstream: false };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.publishBranch']({
    nodeType: 'branch',
    branchName: 'main',
    repoRoot: '/repo',
  });

  assert.equal(vscodeState.warningMessages[0].options.modal, true);
  assert.match(vscodeState.warningMessages[0].message, /no git remote configured/i);
  assert.deepEqual(vscodeState.warningMessages[0].items, ['Add Remote…', 'Cancel']);
  assert.deepEqual(addRemoteCalls, [{ repoRoot: '/repo', remoteName: 'origin', remoteUrl: 'origin' }]);
  assert.deepEqual(vscodeState.executedCommands, []);
  assert.equal(pushBranchCalls.length, 1);
  assert.deepEqual(commandContext.state.commandErrors, []);
  // The inline add-remote refreshes silently; only the publish itself shows a success toast.
  assert.deepEqual(commandContext.state.refreshCalls, [
    { sections: ['local', 'remote', 'remotes'], repoRoots: ['/repo'], fetchRemoteState: false },
  ]);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: 'sync',
      options: { fetchRemoteState: true, forceFetchRemoteState: true },
    },
  ]);
});

test('publishBranch stops before pushing a branch with no commits and offers Source Control', async () => {
  const vscodeState = createVscodeState();
  vscodeState.errorSelector = () => 'Open Source Control';
  const pushBranchCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getBranches() {
        return [{ name: 'main', isCurrent: true, scope: 'local', lastCommit: '', lastCommitDate: '' }];
      },
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async getRemoteDetails() {
        return [
          { name: 'origin', fetchUrl: 'https://example.com/repo.git', pushUrl: 'https://example.com/repo.git' },
        ];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch(repoRoot, branchName, options) {
        pushBranchCalls.push({ repoRoot, branchName, options });
        return {
          branchName,
          upstreamName: `origin/${branchName}`,
          didPull: false,
          didPush: true,
          publishedUpstream: true,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return { branchName: 'main', upstreamName: 'origin/main', didPull: false, didPush: false, publishedUpstream: false };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.publishBranch']({
    nodeType: 'branch',
    branchName: 'main',
    repoRoot: '/repo',
  });

  assert.equal(pushBranchCalls.length, 0);
  assert.match(vscodeState.errorMessages[0].message, /has no commits yet/i);
  assert.deepEqual(vscodeState.errorMessages[0].items, ['Open Source Control']);
  assert.deepEqual(vscodeState.executedCommands, [{ command: 'workbench.view.scm', args: [] }]);
  assert.deepEqual(commandContext.state.commandErrors, []);
  assert.deepEqual(commandContext.state.successRefreshes, []);
});

test('publishBranch prompts for a remote and retries when the publish remote is ambiguous', async () => {
  const vscodeState = createVscodeState();
  vscodeState.quickPickSelector = (items) => items.find((item) => item.label === 'beta');
  const pushBranchCalls = [];
  let pushAttempts = 0;

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async getRemoteDetails() {
        return [
          { name: 'alpha', fetchUrl: 'https://example.com/alpha.git', pushUrl: 'https://example.com/alpha.git' },
          { name: 'beta', fetchUrl: 'https://example.com/beta.git', pushUrl: 'https://example.com/beta.git' },
        ];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch(repoRoot, branchName, options) {
        pushBranchCalls.push({ repoRoot, branchName, options });
        pushAttempts += 1;
        if (pushAttempts === 1) {
          const error = new Error(
            `Cannot determine which remote to publish '${branchName}' to: this repository has multiple remotes (alpha, beta) and none of them is 'origin'.`
          );
          error.name = 'AmbiguousRemoteError';
          error.code = 'GIT_BRANCHES_AMBIGUOUS_REMOTE';
          error.availableRemotes = ['alpha', 'beta'];
          throw error;
        }

        return {
          branchName,
          upstreamName: `${options.explicitRemoteName}/${branchName}`,
          didPull: false,
          didPush: true,
          publishedUpstream: true,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return { branchName: 'main', upstreamName: 'origin/main', didPull: false, didPush: false, publishedUpstream: false };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.publishBranch']({
    nodeType: 'branch',
    branchName: 'main',
    repoRoot: '/repo',
  });

  assert.equal(pushBranchCalls.length, 2);
  assert.equal(pushBranchCalls[1].options.explicitRemoteName, 'beta');
  assert.match(vscodeState.quickPickRequests[0].options.placeHolder, /Select a remote to publish 'main' to/);
  assert.deepEqual(commandContext.state.commandErrors, []);
  assert.equal(commandContext.state.successRefreshes.length, 1);
});

test('publishBranch shows the original error when the publish remote stays ambiguous after one retry', async () => {
  const vscodeState = createVscodeState();
  vscodeState.quickPickSelector = (items) => items.find((item) => item.label === 'beta');
  const pushBranchCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async getRemoteDetails() {
        return [
          { name: 'alpha', fetchUrl: 'https://example.com/alpha.git', pushUrl: 'https://example.com/alpha.git' },
          { name: 'beta', fetchUrl: 'https://example.com/beta.git', pushUrl: 'https://example.com/beta.git' },
        ];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch(repoRoot, branchName, options) {
        pushBranchCalls.push({ repoRoot, branchName, options });
        const error = new Error(
          `Cannot determine which remote to publish '${branchName}' to: this repository has multiple remotes (alpha, beta) and none of them is 'origin'.`
        );
        error.name = 'AmbiguousRemoteError';
        error.code = 'GIT_BRANCHES_AMBIGUOUS_REMOTE';
        error.availableRemotes = ['alpha', 'beta'];
        throw error;
      },
      async renameBranch() {},
      async syncBranch() {
        return { branchName: 'main', upstreamName: 'origin/main', didPull: false, didPush: false, publishedUpstream: false };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.publishBranch']({
    nodeType: 'branch',
    branchName: 'main',
    repoRoot: '/repo',
  });

  assert.equal(pushBranchCalls.length, 2);
  assert.equal(vscodeState.quickPickRequests.length, 1);
  assert.equal(commandContext.state.commandErrors.length, 1);
  assert.equal(commandContext.state.commandErrors[0].prefix, "Failed to publish 'main'");
  assert.match(commandContext.state.commandErrors[0].message, /Cannot determine which remote/i);
  assert.deepEqual(commandContext.state.successRefreshes, []);
});

test('publishBranch reports an unborn branch before prompting to add a remote', async () => {
  const vscodeState = createVscodeState();
  const pushBranchCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getBranches() {
        return [{ name: 'main', isCurrent: true, scope: 'local', lastCommit: '', lastCommitDate: '' }];
      },
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async getRemoteDetails() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch(repoRoot, branchName, options) {
        pushBranchCalls.push({ repoRoot, branchName, options });
        return {
          branchName,
          upstreamName: `origin/${branchName}`,
          didPull: false,
          didPush: true,
          publishedUpstream: true,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return { branchName: 'main', upstreamName: 'origin/main', didPull: false, didPush: false, publishedUpstream: false };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.publishBranch']({
    nodeType: 'branch',
    branchName: 'main',
    repoRoot: '/repo',
  });

  assert.equal(pushBranchCalls.length, 0);
  assert.deepEqual(vscodeState.warningMessages, []);
  assert.match(vscodeState.errorMessages[0].message, /has no commits yet/i);
  assert.deepEqual(commandContext.state.commandErrors, []);
  assert.deepEqual(commandContext.state.successRefreshes, []);
});

test('publishBranch passes the configured preferred remote to the publish attempt', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['remoteHosting.preferredRemote'] = 'upstream';
  const pushBranchCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async getRemoteDetails() {
        return [
          { name: 'upstream', fetchUrl: 'https://example.com/upstream.git', pushUrl: 'https://example.com/upstream.git' },
        ];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch(repoRoot, branchName, options) {
        pushBranchCalls.push({ repoRoot, branchName, options });
        return {
          branchName,
          upstreamName: `upstream/${branchName}`,
          didPull: false,
          didPush: true,
          publishedUpstream: true,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return { branchName: 'main', upstreamName: 'origin/main', didPull: false, didPush: false, publishedUpstream: false };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.publishBranch']({
    nodeType: 'branch',
    branchName: 'main',
    repoRoot: '/repo',
  });

  assert.equal(pushBranchCalls.length, 1);
  assert.equal(pushBranchCalls[0].options.preferredRemoteName, 'upstream');
  assert.deepEqual(commandContext.state.commandErrors, []);
});

test('pullBranchChanges pulls the selected branch and refreshes local state', async () => {
  const vscodeState = createVscodeState();
  const validateSpy = [];
  const pullBranchCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy,
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pullBranchChanges(repoRoot, branchName) {
        pullBranchCalls.push({ repoRoot, branchName });
        return {
          branchName,
          upstreamName: `origin/${branchName}`,
          didPull: true,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.pullBranchChanges']({
    nodeType: 'branch',
    branchName: 'feature/behind',
    repoRoot: '/repo',
  });

  assert.deepEqual(validateSpy, []);
  assert.deepEqual(pullBranchCalls, [{ repoRoot: '/repo', branchName: 'feature/behind' }]);
  assert.deepEqual(commandContext.state.loadingTitles, ["Pulling 'feature/behind'…"]);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: 'sync',
      options: { fetchRemoteState: false },
    },
  ]);
});

test('pushBranchChanges pushes the selected branch and refreshes remote state', async () => {
  const vscodeState = createVscodeState();
  const validateSpy = [];
  const pushBranchCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy,
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pullBranchChanges() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async pushBranch(repoRoot, branchName) {
        pushBranchCalls.push({ repoRoot, branchName });
        return {
          branchName,
          upstreamName: `origin/${branchName}`,
          didPull: false,
          didPush: true,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.pushBranchChanges']({
    nodeType: 'branch',
    branchName: 'feature/ahead',
    repoRoot: '/repo',
  });

  assert.deepEqual(validateSpy, []);
  assert.deepEqual(pushBranchCalls, [{ repoRoot: '/repo', branchName: 'feature/ahead' }]);
  assert.deepEqual(commandContext.state.loadingTitles, ["Pushing 'feature/ahead'…"]);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: 'sync',
      options: { fetchRemoteState: true, forceFetchRemoteState: true },
    },
  ]);
});

test('updateBranchFromSource refreshes remote-tracking sources, revalidates the branch state, and merges the latest source ref', async () => {
  const vscodeState = createVscodeState();
  vscodeState.warningResponses.push('Merge');
  const fetchRemoteStateCalls = [];
  const getBranchesCalls = [];
  const mergeCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async fetchRemoteState(repoRoot) {
        fetchRemoteStateCalls.push(repoRoot);
      },
      async getBranches(repoRoot) {
        getBranchesCalls.push(repoRoot);
        return [
          {
            name: 'feature/demo',
            isCurrent: true,
            scope: 'local',
            createdFromRef: 'refs/remotes/origin/main',
            createdFromDisplayName: 'origin/main',
            sourceBehindCount: 2,
          },
        ];
      },
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async getSourceBranchState() {
        return {
          sourceBehindCount: 2,
          sourceRefMissing: false,
        };
      },
      async mergeRefIntoBranch(repoRoot, branchName, refName) {
        mergeCalls.push({ repoRoot, branchName, refName });
      },
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.updateBranchFromSource']({
    nodeType: 'currentBranch',
    contextValue: 'currentBranch',
    branchName: 'feature/demo',
    repoRoot: '/repo',
    branchInfo: {
      name: 'feature/demo',
      isCurrent: true,
      scope: 'local',
      createdFromRef: 'refs/remotes/origin/main',
      createdFromDisplayName: 'origin/main',
      sourceBehindCount: 1,
    },
  });

  assert.deepEqual(fetchRemoteStateCalls, ['/repo']);
  assert.deepEqual(getBranchesCalls, ['/repo']);
  assert.deepEqual(mergeCalls, [{ repoRoot: '/repo', branchName: 'feature/demo', refName: 'refs/remotes/origin/main' }]);
  assert.deepEqual(commandContext.state.loadingTitles, ["Updating 'feature/demo' from 'origin/main'…"]);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: "Merged 'origin/main' into 'feature/demo'.",
      options: { fetchRemoteState: true, forceFetchRemoteState: true },
    },
  ]);
});

test('updateBranchFromSource matches the current local branch when the clicked item name includes refs/heads prefix', async () => {
  const vscodeState = createVscodeState();
  vscodeState.warningResponses.push('Merge');
  const mergeCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getBranches() {
        return [
          {
            name: 'test2',
            isCurrent: true,
            scope: 'local',
            createdFromRef: 'refs/heads/main',
            createdFromDisplayName: 'main',
            sourceBehindCount: 1,
          },
        ];
      },
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async getSourceBranchState() {
        return {
          sourceBehindCount: 1,
          sourceRefMissing: false,
        };
      },
      async mergeRefIntoBranch(repoRoot, branchName, refName) {
        mergeCalls.push({ repoRoot, branchName, refName });
      },
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.updateBranchFromSource']({
    nodeType: 'currentBranch',
    contextValue: 'currentBranch',
    branchName: 'refs/heads/test2',
    repoRoot: '/repo',
    branchInfo: {
      name: 'refs/heads/test2',
      isCurrent: true,
      scope: 'local',
      createdFromRef: 'refs/heads/main',
      createdFromDisplayName: 'main',
      sourceBehindCount: 1,
    },
  });

  assert.deepEqual(mergeCalls, [{ repoRoot: '/repo', branchName: 'test2', refName: 'refs/heads/main' }]);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: "Merged 'main' into 'refs/heads/test2'.",
      options: { fetchRemoteState: false, forceFetchRemoteState: false },
    },
  ]);
});

test('updateBranchFromSource stops when the refreshed branch is already up to date', async () => {
  const vscodeState = createVscodeState();
  const mergeCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getBranches() {
        return [
          {
            name: 'feature/demo',
            isCurrent: true,
            scope: 'local',
            createdFromRef: 'refs/heads/main',
            createdFromDisplayName: 'main',
            sourceBehindCount: 0,
          },
        ];
      },
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async getSourceBranchState() {
        return {
          sourceBehindCount: 0,
          sourceRefMissing: false,
        };
      },
      async mergeRefIntoBranch(repoRoot, branchName, refName) {
        mergeCalls.push({ repoRoot, branchName, refName });
      },
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.updateBranchFromSource']({
    nodeType: 'currentBranch',
    contextValue: 'currentBranch',
    branchName: 'feature/demo',
    repoRoot: '/repo',
    branchInfo: {
      name: 'feature/demo',
      isCurrent: true,
      scope: 'local',
      createdFromRef: 'refs/heads/main',
      createdFromDisplayName: 'main',
      sourceBehindCount: 1,
    },
  });

  assert.deepEqual(mergeCalls, []);
  assert.deepEqual(commandContext.state.successRefreshes, []);
  assert.match(vscodeState.infoMessages[0], /already up to date with 'main'/i);
  assert.deepEqual(commandContext.state.refreshCalls, [{ fetchRemoteState: false }]);
});

test('updateBranchFromSource stops when the refreshed branch source ref is missing', async () => {
  const vscodeState = createVscodeState();
  const mergeCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getBranches() {
        return [
          {
            name: 'feature/demo',
            isCurrent: true,
            scope: 'local',
            createdFromRef: 'refs/heads/main',
            createdFromDisplayName: 'main',
            sourceBehindCount: 0,
            sourceRefMissing: true,
          },
        ];
      },
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async getSourceBranchState() {
        return {
          sourceBehindCount: 0,
          sourceRefMissing: true,
        };
      },
      async mergeRefIntoBranch(repoRoot, branchName, refName) {
        mergeCalls.push({ repoRoot, branchName, refName });
      },
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.updateBranchFromSource']({
    nodeType: 'currentBranch',
    contextValue: 'currentBranch',
    branchName: 'feature/demo',
    repoRoot: '/repo',
    branchInfo: {
      name: 'feature/demo',
      isCurrent: true,
      scope: 'local',
      createdFromRef: 'refs/heads/main',
      createdFromDisplayName: 'main',
      sourceBehindCount: 1,
    },
  });

  assert.deepEqual(mergeCalls, []);
  assert.deepEqual(commandContext.state.successRefreshes, []);
  assert.match(vscodeState.infoMessages[0], /no longer exists/i);
  assert.deepEqual(commandContext.state.refreshCalls, [{ fetchRemoteState: false }]);
});

test('updateBranchFromSource explains when the current branch has no source metadata', async () => {
  const vscodeState = createVscodeState();

  createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.updateBranchFromSource']({
    nodeType: 'currentBranch',
    contextValue: 'currentBranch',
    branchName: 'feature/demo',
    repoRoot: '/repo',
    branchInfo: {
      name: 'feature/demo',
      isCurrent: true,
      scope: 'local',
    },
  });

  assert.match(vscodeState.infoMessages[0], /does not have source metadata/i);
});

test('updateBranchFromSource refuses inferred bases because the source branch is not exactly known', async () => {
  const vscodeState = createVscodeState();
  const mergeCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getBranches() {
        return [
          {
            name: 'feature/demo',
            isCurrent: true,
            scope: 'local',
            createdFromRef: 'refs/heads/main',
            createdFromDisplayName: 'main',
            createdFromDisplayKind: 'inferred',
            sourceBehindCount: 2,
            sourceRefMissing: false,
          },
        ];
      },
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async getSourceBranchState() {
        return {
          sourceBehindCount: 2,
          sourceRefMissing: false,
        };
      },
      async mergeRefIntoBranch(repoRoot, branchName, refName) {
        mergeCalls.push({ repoRoot, branchName, refName });
      },
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.updateBranchFromSource']({
    nodeType: 'currentBranch',
    contextValue: 'currentBranch',
    branchName: 'feature/demo',
    repoRoot: '/repo',
    branchInfo: {
      name: 'feature/demo',
      isCurrent: true,
      scope: 'local',
      createdFromRef: 'refs/heads/main',
      createdFromDisplayName: 'main',
      createdFromDisplayKind: 'inferred',
      sourceBehindCount: 1,
    },
  });

  assert.deepEqual(mergeCalls, []);
  assert.match(vscodeState.infoMessages[0], /does not have a known source branch/i);
  assert.deepEqual(commandContext.state.refreshCalls, []);
});

test('showBranchActions hides update-from-source when ancestry is only inferred', async () => {
  const vscodeState = createVscodeState();

  createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.showBranchActions']({
    nodeType: 'currentBranch',
    contextValue: 'currentBranch',
    branchName: 'feature/demo-child',
    repoRoot: '/repo',
    branchInfo: {
      name: 'feature/demo-child',
      isCurrent: true,
      scope: 'local',
      createdFromRef: 'refs/heads/main',
      createdFromDisplayName: 'main',
      createdFromDisplayKind: 'inferred',
      sourceBehindCount: 2,
      sourceRefMissing: false,
    },
  });

  assert.equal(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.actionId === 'updateBranchFromSource'
    ),
    false
  );
});

test('updateBranchFromSource updates a non-current branch without checking it out first', async () => {
  const vscodeState = createVscodeState();
  vscodeState.warningResponses.push('Merge');
  const checkoutCalls = [];
  const mergeCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch(repoRoot, branchName) {
        checkoutCalls.push({ repoRoot, branchName });
      },
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getBranches() {
        return [
          {
            name: 'feature/demo',
            isCurrent: false,
            scope: 'local',
            createdFromRef: 'refs/heads/main',
            createdFromDisplayName: 'main',
          },
        ];
      },
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async getSourceBranchState() {
        return {
          sourceBehindCount: 2,
          sourceRefMissing: false,
        };
      },
      async mergeRefIntoBranch(repoRoot, branchName, refName) {
        mergeCalls.push({ repoRoot, branchName, refName });
      },
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });
  commandContext.state.currentBranch = {
    name: 'main',
    isCurrent: true,
    scope: 'local',
  };

  await vscodeState.registeredCommands['gitBranchesPanel.updateBranchFromSource']({
    nodeType: 'branch',
    contextValue: 'branch',
    branchName: 'feature/demo',
    repoRoot: '/repo',
    branchInfo: {
      name: 'feature/demo',
      isCurrent: false,
      scope: 'local',
      createdFromRef: 'refs/heads/main',
      createdFromDisplayName: 'main',
      sourceBehindCount: 2,
    },
  });

  assert.deepEqual(checkoutCalls, []);
  assert.deepEqual(mergeCalls, [{ repoRoot: '/repo', branchName: 'feature/demo', refName: 'refs/heads/main' }]);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: "Merged 'main' into 'feature/demo'.",
      options: { fetchRemoteState: false, forceFetchRemoteState: false },
    },
  ]);
});

test('showBranchActions exposes update from source for current branches with available source commits', async () => {
  const vscodeState = createVscodeState();
  vscodeState.quickPickSelector = (items) =>
    items.find((item) => item.actionId === 'updateBranchFromSource');

  createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  const item = {
    nodeType: 'currentBranch',
    contextValue: 'currentBranch',
    branchName: 'feature/demo',
    repoRoot: '/repo',
    branchInfo: {
      name: 'feature/demo',
      isCurrent: true,
      scope: 'local',
      createdFromRef: 'refs/heads/main',
      createdFromDisplayName: 'main',
      sourceBehindCount: 2,
    },
  };

  await vscodeState.registeredCommands['gitBranchesPanel.showBranchActions'](item);

  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(git-merge) Update from Source Branch'
    )
  );
  assert.deepEqual(vscodeState.executedCommands, [
    {
      command: 'gitBranchesPanel.updateBranchFromSource',
      args: [item],
    },
  ]);
});

test('showBranchActions exposes update from source for current branches with source metadata in branch info', async () => {
  const vscodeState = createVscodeState();
  vscodeState.quickPickSelector = (items) =>
    items.find((item) => item.actionId === 'updateBranchFromSource');

  createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  const item = {
    nodeType: 'currentBranch',
    contextValue: 'currentBranch',
    branchName: 'feature/demo',
    repoRoot: '/repo',
    branchInfo: {
      name: 'feature/demo',
      isCurrent: true,
      scope: 'local',
      createdFromRef: 'refs/heads/main',
      createdFromDisplayName: 'main',
      sourceBehindCount: 2,
      sourceRefMissing: false,
    },
  };

  await vscodeState.registeredCommands['gitBranchesPanel.showBranchActions'](item);

  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(git-merge) Update from Source Branch'
    )
  );
});

test('showBranchActions exposes update from source for non-current branches with a valid source even when already up to date', async () => {
  const vscodeState = createVscodeState();
  vscodeState.quickPickSelector = (items) =>
    items.find((item) => item.actionId === 'updateBranchFromSource');

  createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.showBranchActions']({
    nodeType: 'branch',
    contextValue: 'branch',
    branchName: 'feature/demo-child',
    repoRoot: '/repo',
    branchInfo: {
      name: 'feature/demo-child',
      isCurrent: false,
      scope: 'local',
      createdFromRef: 'refs/heads/feature/demo-source',
      createdFromDisplayName: 'feature/demo-source',
      sourceBehindCount: 0,
      sourceRefMissing: false,
    },
  });

  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(git-merge) Update from Source Branch'
    )
  );
});

test('showBranchActions hides update from source for local branches without exact source metadata', async () => {
  const vscodeState = createVscodeState();
  createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.showBranchActions']({
    nodeType: 'branch',
    contextValue: 'branch',
    branchName: 'feature/no-source',
    repoRoot: '/repo',
    branchInfo: {
      name: 'feature/no-source',
      isCurrent: false,
      scope: 'local',
    },
  });

  assert.equal(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.actionId === 'updateBranchFromSource'
    ),
    false
  );
});

test('showBranchActions exposes single-branch pull for tracked local branches', async () => {
  const vscodeState = createVscodeState();
  vscodeState.quickPickSelector = (items) =>
    items.find((item) => item.actionId === 'pullBranchChanges');

  createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  const item = {
    nodeType: 'branch',
    contextValue: 'branch',
    branchName: 'feature/demo',
    repoRoot: '/repo',
    branchInfo: {
      name: 'feature/demo',
      isCurrent: false,
      scope: 'local',
      upstreamName: 'origin/feature/demo',
    },
  };

  await vscodeState.registeredCommands['gitBranchesPanel.showBranchActions'](item);

  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(sync) Sync Branch'
    )
  );
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(repo-pull) Pull Branch Changes'
    )
  );
  assert.ok(
    !vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(repo-push) Push Branch Changes'
    )
  );
  assert.deepEqual(vscodeState.executedCommands, [
    {
      command: 'gitBranchesPanel.pullBranchChanges',
      args: [item],
    },
  ]);
});

test('showBranchActions exposes push changes for tracked branches with outgoing commits', async () => {
  const vscodeState = createVscodeState();
  vscodeState.quickPickSelector = (items) =>
    items.find((item) => item.actionId === 'pushBranchChanges');

  createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pullBranchChanges() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  const item = {
    nodeType: 'branch',
    contextValue: 'branch:ahead',
    branchName: 'feature/demo',
    repoRoot: '/repo',
    branchInfo: {
      name: 'feature/demo',
      isCurrent: false,
      scope: 'local',
      upstreamName: 'origin/feature/demo',
      aheadCount: 2,
      behindCount: 0,
    },
  };

  await vscodeState.registeredCommands['gitBranchesPanel.showBranchActions'](item);

  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(repo-pull) Pull Branch Changes'
    )
  );
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(repo-push) Push Branch Changes'
    )
  );
  assert.deepEqual(vscodeState.executedCommands, [
    {
      command: 'gitBranchesPanel.pushBranchChanges',
      args: [item],
    },
  ]);
});

test('showBranchActions opens an iconized quick pick for publishable branches and routes the selection', async () => {
  const vscodeState = createVscodeState();
  vscodeState.quickPickSelector = (items) =>
    items.find((item) => item.actionId === 'publishBranch');
  const validateSpy = [];

  createBranchCommandsModule({
    vscodeState,
    validateSpy,
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return { branchName: 'main', upstreamName: 'origin/main', didPull: false, didPush: false, publishedUpstream: false };
      },
      async renameBranch() {},
      async syncBranch() {
        return { branchName: 'main', upstreamName: 'origin/main', didPull: false, didPush: false, publishedUpstream: false };
      },
    },
  });

  const item = {
    nodeType: 'branch',
    contextValue: 'publishableBranch',
    branchName: 'feature/offline',
    repoRoot: '/repo',
  };

  await vscodeState.registeredCommands['gitBranchesPanel.showBranchActions'](item);

  assert.deepEqual(validateSpy, []);
  assert.equal(vscodeState.quickPickRequests.length, 1);
  assert.match(vscodeState.quickPickRequests[0].options.placeHolder, /feature\/offline/);
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(cloud-upload) Publish Branch'
    )
  );
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(arrow-right) Checkout Branch'
    )
  );
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(new-folder) Create Worktree...'
    )
  );
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) =>
        quickPickItem.label === '$(git-commit) Cherry-pick into Current Branch'
    )
  );
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(trash) Delete Branch'
    )
  );
  assert.ok(
    !vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(sync) Sync Branch'
    )
  );
  assert.deepEqual(vscodeState.executedCommands, [
    {
      command: 'gitBranchesPanel.publishBranch',
      args: [item],
    },
  ]);
});

test('showBranchActions keeps current-branch checkout available even when the primary menu setting hides it', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['branchContextMenu.primaryActions'] = ['copyBranchName'];

  createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.showBranchActions']({
    nodeType: 'currentBranch',
    contextValue: 'currentBranch',
    branchName: 'main',
    repoRoot: '/repo',
    branchInfo: {
      name: 'main',
      isCurrent: true,
      scope: 'local',
    },
  });

  assert.equal(vscodeState.quickPickRequests.length, 1);
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(arrow-right) Checkout Branch'
    )
  );
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(copy) Copy Branch Name'
    )
  );
});

test('showBranchActions exposes compare-with-upstream, history, and advanced actions for tracked local branches', async () => {
  const vscodeState = createVscodeState();

  createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async getRemoteDefaultBranch() {
        return 'main';
      },
      async getRemoteDetails() {
        return [
          {
            name: 'origin',
            fetchUrl: 'https://github.com/octo/repo.git',
            pushUrl: 'https://github.com/octo/repo.git',
          },
        ];
      },
      async mergeBranchIntoCurrent() {},
      parseCustomRemoteHostingProviders() {
        return [];
      },
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async removeRemoteTrackingRef() {},
      resolveCompareBaseBranch() {
        return 'main';
      },
      resolveHostedRepository() {
        return {
          provider: 'github',
          providerLabel: 'GitHub',
          remoteName: 'origin',
          remoteUrl: 'https://github.com/octo/repo.git',
          hostRoot: 'https://github.com',
          namespace: 'octo',
          repository: 'repo',
        };
      },
      resolveRemoteBranchName(branchName) {
        return branchName;
      },
      resolveRemoteNameForBranch() {
        return 'origin';
      },
      getUpstreamBranchName(upstreamName) {
        return upstreamName?.split('/').slice(1).join('/');
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      buildBranchWebUrl() {
        return 'https://github.com/octo/repo/tree/feature/demo';
      },
      buildCompareWebUrl() {
        return 'https://github.com/octo/repo/compare/main...feature/demo';
      },
      buildPullRequestWebUrl() {
        return 'https://github.com/octo/repo/compare/main...feature/demo?expand=1';
      },
      async cherryPickRef() {},
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.showBranchActions']({
    nodeType: 'branch',
    contextValue: 'branch',
    branchName: 'feature/demo',
    repoRoot: '/repo',
    branchInfo: {
      name: 'feature/demo',
      isCurrent: false,
      scope: 'local',
      upstreamName: 'origin/feature/demo',
    },
  });

  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(diff-multiple) Compare with Upstream'
    )
  );
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(history) Show Branch Commits'
    )
  );
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(diff-multiple) Open Changed Files for Ref'
    )
  );
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(git-merge) Rebase Current onto Selected'
    )
  );
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(git-merge) Rebase Selected onto Current'
    )
  );
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(git-merge) Squash Merge into Current'
    )
  );
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(discard) Reset Current to Selected…'
    )
  );
  assert.ok(
    !vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(tools) Advanced Branch Operations...'
    )
  );
});

test('deleteBranch blocks deletion of protected branches before any git command runs', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues.protectedBranchNames = ['release/2026.06'];
  const deleteBranchCalls = [];

  createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch(repoRoot, branchName, force) {
        deleteBranchCalls.push({ repoRoot, branchName, force });
      },
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return { branchName: 'main', upstreamName: 'origin/main', didPull: false, didPush: false, publishedUpstream: false };
      },
      async renameBranch() {},
      async syncBranch() {
        return { branchName: 'main', upstreamName: 'origin/main', didPull: false, didPush: false, publishedUpstream: false };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.deleteBranch']({
    nodeType: 'branch',
    branchName: 'release/2026.06',
    repoRoot: '/repo',
  });

  assert.deepEqual(deleteBranchCalls, []);
  assert.match(
    vscodeState.warningMessages[0].message,
    /protected from deletion by 'gitBranchesPanel\.protectedBranchNames'/
  );
});

test('showBranchActions adapts the quick pick for remote branches', async () => {
  const vscodeState = createVscodeState();
  vscodeState.quickPickSelector = (items) => items.find((item) => item.actionId === 'deleteBranch');
  const validateSpy = [];

  createBranchCommandsModule({
    vscodeState,
    validateSpy,
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return { branchName: 'main', upstreamName: 'origin/main', didPull: false, didPush: false, publishedUpstream: false };
      },
      async renameBranch() {},
      async syncBranch() {
        return { branchName: 'main', upstreamName: 'origin/main', didPull: false, didPush: false, publishedUpstream: false };
      },
    },
  });

  const item = {
    nodeType: 'remoteBranch',
    contextValue: 'remoteBranch',
    branchName: 'origin/feature/demo',
    repoRoot: '/repo',
  };

  await vscodeState.registeredCommands['gitBranchesPanel.showBranchActions'](item);

  assert.deepEqual(validateSpy, []);
  assert.equal(vscodeState.quickPickRequests.length, 1);
  assert.ok(
    !vscodeState.quickPickRequests[0].items.some((quickPickItem) => /Sync Branch/.test(quickPickItem.label))
  );
  assert.ok(
    !vscodeState.quickPickRequests[0].items.some((quickPickItem) => /Publish Branch/.test(quickPickItem.label))
  );
  assert.ok(
    !vscodeState.quickPickRequests[0].items.some((quickPickItem) => /Rename Branch/.test(quickPickItem.label))
  );
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(trash) Delete Branch'
    )
  );
  assert.deepEqual(vscodeState.executedCommands, [
    {
      command: 'gitBranchesPanel.deleteBranch',
      args: [item],
    },
  ]);
});

test('showBranchActions exposes stale remote-tracking cleanup instead of remote delete', async () => {
  const vscodeState = createVscodeState();
  vscodeState.quickPickSelector = (items) =>
    items.find((item) => item.actionId === 'removeStaleRemoteTrackingRef');

  createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async getRemoteBranchTrackingState() {
        return 'stale';
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async removeRemoteTrackingRef() {},
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  const item = {
    nodeType: 'staleRemoteBranch',
    contextValue: 'staleRemoteBranch',
    branchName: 'ghost/feature/demo',
    branchInfo: {
      name: 'ghost/feature/demo',
      isCurrent: false,
      scope: 'remote',
      remoteName: 'ghost',
      remoteTrackingState: 'stale',
    },
    repoRoot: '/repo',
  };

  await vscodeState.registeredCommands['gitBranchesPanel.showBranchActions'](item);

  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(trash) Remove Stale Tracking Ref'
    )
  );
  assert.ok(
    !vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(trash) Delete Branch'
    )
  );
  assert.ok(
    !vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(arrow-right) Checkout Branch'
    )
  );
  assert.deepEqual(vscodeState.executedCommands, [
    {
      command: 'gitBranchesPanel.removeStaleRemoteTrackingRef',
      args: [item],
    },
  ]);
});

test('deleteBranch offers retry without hook when remote deletion is blocked by a local pre-push hook', async () => {
  const vscodeState = createVscodeState();
  vscodeState.warningResponses.push('Delete', 'Retry Without Hook');
  vscodeState.errorSelector = (_message, items) => items[0];
  const deleteRemoteBranchCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch(repoRoot, branchName, options = {}) {
        deleteRemoteBranchCalls.push({ repoRoot, branchName, options });
        if (!options.skipPushHooks) {
          throw new Error(
            "Command failed: git push origin --delete feature/demo\npre-push: blocked branch deletion push to refs/heads/feature/demo on origin.\nerror: failed to push some refs to 'https://github.com/example/repo.git'"
          );
        }
      },
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async getRemoteBranchTrackingState() {
        return 'live';
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async removeRemoteTrackingRef() {},
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.deleteBranch']({
    nodeType: 'remoteBranch',
    branchName: 'origin/feature/demo',
    repoRoot: '/repo',
    branchInfo: {
      name: 'origin/feature/demo',
      isCurrent: false,
      scope: 'remote',
      remoteName: 'origin',
      remoteTrackingState: 'live',
    },
  });

  assert.deepEqual(deleteRemoteBranchCalls, [
    {
      repoRoot: '/repo',
      branchName: 'origin/feature/demo',
      options: { skipPushHooks: undefined },
    },
    {
      repoRoot: '/repo',
      branchName: 'origin/feature/demo',
      options: { skipPushHooks: true },
    },
  ]);
  assert.equal(vscodeState.warningMessages[0].options.modal, true);
  assert.match(vscodeState.errorMessages[0].message, /blocked by a local Git pre-push hook/i);
  assert.deepEqual(commandContext.state.successRefreshes.at(-1), {
    message: "Deleted remote branch 'origin/feature/demo'.",
    options: { fetchRemoteState: true, forceFetchRemoteState: true },
  });
});

test('deleteBranch offers stale tracking cleanup when the remote is missing', async () => {
  const vscodeState = createVscodeState();
  vscodeState.errorSelector = (_message, items) => items[0];
  const removeRemoteTrackingRefCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async getRemoteBranchTrackingState() {
        return 'stale';
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async removeRemoteTrackingRef(repoRoot, branchName) {
        removeRemoteTrackingRefCalls.push({ repoRoot, branchName });
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.deleteBranch']({
    nodeType: 'remoteBranch',
    branchName: 'ghost/feature/demo',
    repoRoot: '/repo',
    branchInfo: {
      name: 'ghost/feature/demo',
      isCurrent: false,
      scope: 'remote',
      remoteName: 'ghost',
      remoteTrackingState: 'stale',
    },
  });

  assert.deepEqual(removeRemoteTrackingRefCalls, [
    {
      repoRoot: '/repo',
      branchName: 'ghost/feature/demo',
    },
  ]);
  assert.match(vscodeState.errorMessages[0].message, /remote 'ghost'/i);
  assert.deepEqual(commandContext.state.successRefreshes.at(-1), {
    message: "Removed stale tracking ref 'ghost/feature/demo'.",
    options: { fetchRemoteState: false },
  });
});

test('newBranchFromSelectedAndCheckout creates a branch from a missing upstream branch', async () => {
  const vscodeState = createVscodeState();
  vscodeState.inputBoxResponse = ' feature/new-feature ';
  const validateSpy = [];
  const sanitizeSpy = [];
  const normalizeSpy = [];
  const createBranchFromRefCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy,
    sanitizeSpy,
    sanitizeImpl() {
      return 'feature/new-feature';
    },
    normalizeSpy,
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef(repoRoot, branchName, startPoint, options) {
        createBranchFromRefCalls.push({ repoRoot, branchName, startPoint, options });
      },
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.newBranchFromSelectedAndCheckout']({
    nodeType: 'missingUpstreamBranch',
    branchName: 'feature/old-feature',
    repoRoot: '/repo',
  });

  assert.equal(await vscodeState.inputBoxRequests[0].validateInput('anything at all'), undefined);
  assert.deepEqual(validateSpy, [
    {
      value: 'anything at all',
      currentName: 'feature/old-feature',
      options: { normalize: false },
    },
  ]);
  assert.deepEqual(sanitizeSpy, [' feature/new-feature ']);
  assert.deepEqual(normalizeSpy, []);
  assert.deepEqual(createBranchFromRefCalls, [
    {
      repoRoot: '/repo',
      branchName: 'feature/new-feature',
      startPoint: 'feature/old-feature',
      options: { checkout: true, sourceRef: 'refs/heads/feature/old-feature' },
    },
  ]);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: "Created and switched to 'feature/new-feature' from 'feature/old-feature'.",
      options: { fetchRemoteState: false },
    },
  ]);
});

test('deleteBranch deletes a missing upstream branch with confirmation', async () => {
  const vscodeState = createVscodeState();
  vscodeState.warningResponses.push('Delete');
  const deleteBranchCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch(repoRoot, branchName, force) {
        deleteBranchCalls.push({ repoRoot, branchName, force });
      },
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.deleteBranch']({
    nodeType: 'missingUpstreamBranch',
    branchName: 'feature/old-feature',
    repoRoot: '/repo',
  });

  assert.deepEqual(deleteBranchCalls, [
    { repoRoot: '/repo', branchName: 'feature/old-feature', force: false },
  ]);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: "Deleted branch 'feature/old-feature'.",
      options: {},
    },
  ]);
});

test('showBranchActions exposes actions for missing upstream branches', async () => {
  const vscodeState = createVscodeState();
  vscodeState.quickPickSelector = (items) => items.find((item) => item.actionId === 'deleteBranch');
  const validateSpy = [];

  createBranchCommandsModule({
    vscodeState,
    validateSpy,
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  const item = {
    nodeType: 'missingUpstreamBranch',
    contextValue: 'missingUpstreamBranch',
    branchName: 'feature/old-feature',
    repoRoot: '/repo',
  };

  await vscodeState.registeredCommands['gitBranchesPanel.showBranchActions'](item);

  assert.deepEqual(validateSpy, []);
  assert.equal(vscodeState.quickPickRequests.length, 1);
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(cloud-upload) Publish Branch'
    )
  );
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(arrow-right) Checkout Branch'
    )
  );
  assert.ok(
    vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(trash) Delete Branch'
    )
  );
  assert.ok(
    !vscodeState.quickPickRequests[0].items.some(
      (quickPickItem) => quickPickItem.label === '$(sync) Sync Branch'
    )
  );
  assert.deepEqual(vscodeState.executedCommands, [
    {
      command: 'gitBranchesPanel.deleteBranch',
      args: [item],
    },
  ]);
});

test('renameSelectedBranch renames the selected local branch in the focused tree view', async () => {
  const vscodeState = createVscodeState();
  vscodeState.inputBoxResponse = 'feature/renamed';
  const renameBranchCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch(repoRoot, branchName, newBranchName) {
        renameBranchCalls.push({ repoRoot, branchName, newBranchName });
      },
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  commandContext.state.selectedItemsByViewId.set('gitBranchesPanel', {
    nodeType: 'branch',
    branchName: 'feature/demo',
    repoRoot: '/repo',
    branchInfo: {
      name: 'feature/demo',
      isCurrent: false,
      scope: 'local',
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.renameSelectedBranch']('gitBranchesPanel');

  assert.deepEqual(commandContext.state.selectedItemRequests, ['gitBranchesPanel']);
  assert.equal(vscodeState.inputBoxRequests.length, 1);
  assert.equal(vscodeState.inputBoxRequests[0].prompt, "Rename 'feature/demo' to:");
  assert.equal(vscodeState.inputBoxRequests[0].value, 'feature/demo');
  assert.deepEqual(renameBranchCalls, [
    {
      repoRoot: '/repo',
      branchName: 'feature/demo',
      newBranchName: 'feature/renamed',
    },
  ]);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: "Renamed branch to 'feature/renamed'.",
      options: {},
    },
  ]);
});

test('renameSelectedBranch ignores non-local selected items', async () => {
  const vscodeState = createVscodeState();
  const renameBranchCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch(repoRoot, branchName, newBranchName) {
        renameBranchCalls.push({ repoRoot, branchName, newBranchName });
      },
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  commandContext.state.selectedItemsByViewId.set('gitBranchesSCM', {
    nodeType: 'remoteBranch',
    branchName: 'origin/feature/demo',
    repoRoot: '/repo',
    branchInfo: {
      name: 'origin/feature/demo',
      isCurrent: false,
      scope: 'remote',
      remoteName: 'origin',
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.renameSelectedBranch']('gitBranchesSCM');

  assert.deepEqual(commandContext.state.selectedItemRequests, ['gitBranchesSCM']);
  assert.equal(vscodeState.inputBoxRequests.length, 0);
  assert.deepEqual(renameBranchCalls, []);
  assert.deepEqual(commandContext.state.successRefreshes, []);
});

test('checkout prompts to create a new branch when checkout would overwrite local changes', async () => {
  const vscodeState = createVscodeState();
  vscodeState.warningResponses.push('Create a new branch');
  vscodeState.inputBoxResponse = 'feature/recovery';
  const branchCreateCalls = [];
  const checkoutCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch(repoRoot, branchName) {
        checkoutCalls.push({ repoRoot, branchName });
        throw new Error(
          "error: Your local changes to the following files would be overwritten by checkout:"
        );
      },
      async checkoutRemoteBranch() {
        throw new Error('checkout conflict');
      },
      async createBranch(repoRoot, branchName) {
        branchCreateCalls.push({ repoRoot, branchName });
      },
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout']({
    nodeType: 'branch',
    branchName: 'main',
    repoRoot: '/repo',
  });

  assert.deepEqual(checkoutCalls, [{ repoRoot: '/repo', branchName: 'main' }]);
  assert.deepEqual(branchCreateCalls, [{ repoRoot: '/repo', branchName: 'feature/recovery' }]);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: "Created branch 'feature/recovery' from the current commit and kept the current changes there.",
      options: { fetchRemoteState: false },
    },
  ]);
});

test('checkout cancels when the user declines conflict recovery', async () => {
  const vscodeState = createVscodeState();
  vscodeState.warningResponses.push('Cancel');
  const checkoutCalls = [];
  const discardCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch(repoRoot, branchName) {
        checkoutCalls.push({ repoRoot, branchName });
        throw new Error('error: Your local changes to the following files would be overwritten by checkout:');
      },
      async checkoutRemoteBranch() {
        throw new Error('checkout conflict');
      },
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
    gitSharedMock: {
      async runGit(repoRoot, args) {
        discardCalls.push({ repoRoot, args });
        return { stdout: '', stderr: '' };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout']({
    nodeType: 'branch',
    branchName: 'feature/demo',
    repoRoot: '/repo',
  });

  assert.deepEqual(checkoutCalls, [{ repoRoot: '/repo', branchName: 'feature/demo' }]);
  assert.deepEqual(discardCalls, []);
  assert.deepEqual(commandContext.state.commandErrors, []);
});

test('checkout discards local changes and retries checkout when requested', async () => {
  const vscodeState = createVscodeState();
  vscodeState.warningResponses.push('Discard local changes and switch');
  const checkoutCalls = [];
  const discardCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch(repoRoot, branchName) {
        checkoutCalls.push({ repoRoot, branchName });
        if (checkoutCalls.length === 1) {
          throw new Error('error: Your local changes to the following files would be overwritten by checkout:');
        }
      },
      async checkoutRemoteBranch() {
        throw new Error('checkout conflict');
      },
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
    gitSharedMock: {
      async runGit(repoRoot, args) {
        discardCalls.push({ repoRoot, args });
        return { stdout: '', stderr: '' };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout']({
    nodeType: 'branch',
    branchName: 'feature/demo',
    repoRoot: '/repo',
  });

  assert.ok(
    vscodeState.warningMessages.some((warning) =>
      warning.message.includes('git reset --hard and git clean -fd')
    )
  );
  assert.deepEqual(checkoutCalls, [
    { repoRoot: '/repo', branchName: 'feature/demo' },
    { repoRoot: '/repo', branchName: 'feature/demo' },
  ]);
  assert.deepEqual(discardCalls, [
    { repoRoot: '/repo', args: ['reset', '--hard', 'HEAD'] },
    { repoRoot: '/repo', args: ['clean', '-fd'] },
  ]);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: "Switched to 'feature/demo'.",
      options: { fetchRemoteState: false },
    },
  ]);
});

test('cherryPickIntoCurrent confirms, cherry-picks, and refreshes once', async () => {
  const vscodeState = createVscodeState();
  vscodeState.warningResponses.push('Cherry-pick');
  const cherryPickCalls = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: {
      async checkoutBranch() {},
      async checkoutRemoteBranch() {},
      async cherryPickRef(repoRoot, refName) {
        cherryPickCalls.push({ repoRoot, refName });
      },
      async createBranch() {},
      async createBranchFromRef() {},
      async deleteBranch() {},
      async deleteRemoteBranch() {},
      async getDiffFilesBetweenRefs() {
        return [];
      },
      async mergeBranchIntoCurrent() {},
      async pushBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
      async renameBranch() {},
      async syncBranch() {
        return {
          branchName: 'main',
          upstreamName: 'origin/main',
          didPull: false,
          didPush: false,
          publishedUpstream: false,
        };
      },
    },
  });
  commandContext.state.currentBranch = {
    name: 'main',
    isCurrent: true,
  };

  await vscodeState.registeredCommands['gitBranchesPanel.cherryPickIntoCurrent']({
    nodeType: 'branch',
    branchName: 'feature/demo',
    repoRoot: '/repo',
  });

  assert.deepEqual(cherryPickCalls, [{ repoRoot: '/repo', refName: 'feature/demo' }]);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: "Cherry-picked 'feature/demo' into 'main'.",
      options: { fetchRemoteState: false },
    },
  ]);
});

function parseMockRemoteBranchReference(remoteBranchName) {
  const [remoteName, ...branchSegments] = String(remoteBranchName).split('/');
  const branchName = branchSegments.join('/').trim();

  if (!remoteName || !branchName || branchName === 'HEAD') {
    return null;
  }

  return { remoteName, branchName, fullName: remoteBranchName };
}

function createTrackedLocalBranch(name, extra = {}) {
  return {
    name,
    isCurrent: false,
    scope: 'local',
    upstreamName: `origin/${name}`,
    upstreamMissing: false,
    ...extra,
  };
}

function createCheckoutHookGitMock(events, overrides = {}) {
  return {
    async checkoutBranch(repoRoot, branchName) {
      events.push(`checkout:${branchName}`);
    },
    async checkoutRemoteBranch(repoRoot, branchName) {
      events.push(`checkout-remote:${branchName}`);
      return {
        localBranchName: branchName.split('/').slice(1).join('/'),
        remoteBranchName: branchName,
        createdLocalBranch: true,
      };
    },
    async createBranch(repoRoot, branchName) {
      events.push(`create:${branchName}`);
    },
    async createBranchFromRef() {},
    async deleteBranch(repoRoot, branchName, force) {
      events.push(`delete:${branchName}:${force}`);
    },
    async deleteRemoteBranch() {},
    async fetchAllRemotes() {
      events.push('fetch-all');
    },
    async fetchBranch(repoRoot, remoteName, branchName) {
      events.push(`fetch:${remoteName}/${branchName}`);
    },
    async fetchRemoteState() {
      events.push('fetch-all-prune');
    },
    async getBranches() {
      return [];
    },
    async getRemoteBranches() {
      return [];
    },
    async getRemotes() {
      return ['origin'];
    },
    async getDiffFilesBetweenRefs() {
      return [];
    },
    async mergeBranchIntoCurrent() {},
    parseRemoteBranchReference(remoteBranchName) {
      return parseMockRemoteBranchReference(remoteBranchName);
    },
    async pullBranchChanges(repoRoot, branchName) {
      events.push(`pull:${branchName}`);
      return {
        branchName,
        upstreamName: `origin/${branchName}`,
        didPull: true,
        didPush: false,
        publishedUpstream: false,
      };
    },
    async pushBranch() {
      return {
        branchName: 'main',
        upstreamName: 'origin/main',
        didPull: false,
        didPush: false,
        publishedUpstream: false,
      };
    },
    async renameBranch() {},
    async resolveBranchSyncTarget(repoRoot, branchName) {
      return {
        remoteName: 'origin',
        remoteBranchName: branchName,
        upstreamName: `origin/${branchName}`,
        hasConfiguredUpstream: true,
      };
    },
    async syncBranch() {
      return {
        branchName: 'main',
        upstreamName: 'origin/main',
        didPull: false,
        didPush: false,
        publishedUpstream: false,
      };
    },
    ...overrides,
  };
}

function createLocalCheckoutItem(branchName, branchInfo) {
  return {
    nodeType: 'branch',
    branchName,
    repoRoot: '/repo',
    ...(branchInfo ? { branchInfo } : {}),
  };
}

test('checkout with hooks disabled by default keeps the legacy flow', async () => {
  const vscodeState = createVscodeState();
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo', createTrackedLocalBranch('feature/demo'))
  );

  assert.deepEqual(events, ['checkout:feature/demo']);
  assert.deepEqual(commandContext.state.loadingTitles, []);
  assert.deepEqual(commandContext.state.successRefreshes, [
    { message: "Switched to 'feature/demo'.", options: { fetchRemoteState: false } },
  ]);
  assert.deepEqual(commandContext.state.commandErrors, []);
});

test('checkout fetches the selected branch upstream before checkout when configured', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] = 'fetchSelectedBranch';
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events, {
      async getBranches() {
        return [createTrackedLocalBranch('feature/demo')];
      },
    }),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo', createTrackedLocalBranch('feature/demo'))
  );

  assert.deepEqual(events, ['fetch:origin/feature/demo', 'checkout:feature/demo']);
  assert.deepEqual(commandContext.state.loadingTitles, [
    "Fetching 'origin/feature/demo' before checkout…",
  ]);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message: "Switched to 'feature/demo'. Fetched 'origin/feature/demo'.",
      options: { fetchRemoteState: false },
    },
  ]);
});

test('checkout skips fetching a publishable branch without an upstream and still checks out', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] = 'fetchSelectedBranch';
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events, {
      async getBranches() {
        return [{ name: 'feature/offline', isCurrent: false, scope: 'local' }];
      },
      async resolveBranchSyncTarget(repoRoot, branchName) {
        return {
          remoteName: 'origin',
          remoteBranchName: branchName,
          upstreamName: `origin/${branchName}`,
          hasConfiguredUpstream: false,
        };
      },
    }),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/offline', {
      name: 'feature/offline',
      isCurrent: false,
      scope: 'local',
    })
  );

  assert.deepEqual(events, ['checkout:feature/offline']);
  assert.match(
    commandContext.state.successRefreshes[0].message,
    /Skipped fetching 'feature\/offline' because it has no upstream configured\./
  );
});

test('checkout skips fetching when publish remote resolution is ambiguous and still checks out', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] = 'fetchSelectedBranch';
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events, {
      async getBranches() {
        return [{ name: 'feature/offline', isCurrent: false, scope: 'local' }];
      },
      async resolveBranchSyncTarget() {
        const error = new Error(
          "Cannot determine which remote to publish 'feature/offline' to: this repository has multiple remotes (alpha, beta) and none of them is 'origin'."
        );
        error.name = 'AmbiguousRemoteError';
        error.code = 'GIT_BRANCHES_AMBIGUOUS_REMOTE';
        error.availableRemotes = ['alpha', 'beta'];
        throw error;
      },
    }),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/offline', {
      name: 'feature/offline',
      isCurrent: false,
      scope: 'local',
    })
  );

  assert.deepEqual(events, ['checkout:feature/offline']);
  assert.match(
    commandContext.state.successRefreshes[0].message,
    /Skipped fetching 'feature\/offline': Cannot determine which remote to publish/i
  );
});

test('checkout fetches all remotes or all remotes with pruning before checkout when configured', async () => {
  const fetchAllState = createVscodeState();
  fetchAllState.configurationValues['checkout.beforeCheckoutAction'] = 'fetchAllBranches';
  const fetchAllEvents = [];
  const fetchAllModule = createBranchCommandsModule({
    vscodeState: fetchAllState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(fetchAllEvents),
  });

  await fetchAllState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo')
  );

  assert.deepEqual(fetchAllEvents, ['fetch-all', 'checkout:feature/demo']);
  assert.deepEqual(fetchAllModule.commandContext.state.loadingTitles, ['Fetching all remotes…']);
  assert.equal(
    fetchAllModule.commandContext.state.successRefreshes[0].message,
    "Switched to 'feature/demo'. Fetched all remotes."
  );

  const pruneState = createVscodeState();
  pruneState.configurationValues['checkout.beforeCheckoutAction'] = 'fetchAllAndPruneBranches';
  const pruneEvents = [];
  const pruneModule = createBranchCommandsModule({
    vscodeState: pruneState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(pruneEvents),
  });

  await pruneState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo')
  );

  assert.deepEqual(pruneEvents, ['fetch-all-prune', 'checkout:feature/demo']);
  assert.deepEqual(pruneModule.commandContext.state.loadingTitles, [
    'Fetching and pruning remotes…',
  ]);
  assert.equal(
    pruneModule.commandContext.state.successRefreshes[0].message,
    "Switched to 'feature/demo'. Fetched all remotes and pruned deleted refs."
  );
});

test('checkout warns and continues when the before-checkout fetch fails', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] = 'fetchSelectedBranch';
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events, {
      async fetchBranch() {
        throw new Error('Network unreachable');
      },
      async getBranches() {
        return [createTrackedLocalBranch('feature/demo')];
      },
    }),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo', createTrackedLocalBranch('feature/demo'))
  );

  assert.deepEqual(events, ['checkout:feature/demo']);
  assert.match(
    commandContext.state.successRefreshes[0].message,
    /Before-checkout fetch failed: Network unreachable\./
  );
  assert.deepEqual(commandContext.state.commandErrors, []);
});

test('checkout pulls the selected branch before checkout when configured', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] = 'pullSelectedBranch';
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events, {
      async getBranches() {
        return [createTrackedLocalBranch('feature/demo')];
      },
    }),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo', createTrackedLocalBranch('feature/demo'))
  );

  assert.deepEqual(events, ['pull:feature/demo', 'checkout:feature/demo']);
  assert.deepEqual(commandContext.state.loadingTitles, ["Pulling 'feature/demo'…"]);
  assert.equal(
    commandContext.state.successRefreshes[0].message,
    "Switched to 'feature/demo'. Pulled 'feature/demo'."
  );
});

test('checkout aborts when the before-checkout pull fails', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] = 'pullSelectedBranch';
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events, {
      async getBranches() {
        return [createTrackedLocalBranch('feature/demo')];
      },
      async pullBranchChanges() {
        events.push('pull:feature/demo');
        throw new Error('diverged');
      },
    }),
  });
  let trackerResets = 0;
  commandContext.context.activationTracker.reset = () => {
    trackerResets += 1;
  };

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo', createTrackedLocalBranch('feature/demo'))
  );

  assert.deepEqual(events, ['pull:feature/demo']);
  assert.deepEqual(commandContext.state.commandErrors, [
    { prefix: "Failed to pull 'feature/demo' before checkout", message: 'diverged' },
  ]);
  assert.deepEqual(commandContext.state.successRefreshes, []);
  assert.equal(trackerResets, 1);
});

test('checkout aborts when pull conflict recovery keeps changes on a new branch', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] = 'pullSelectedBranch';
  vscodeState.warningResponses.push('Create a new branch');
  vscodeState.inputBoxResponse = 'feature/recovery';
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events, {
      async getBranches() {
        return [createTrackedLocalBranch('feature/demo')];
      },
      async pullBranchChanges() {
        events.push('pull:feature/demo');
        throw new Error(
          'error: Your local changes to the following files would be overwritten by pull:'
        );
      },
    }),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo', createTrackedLocalBranch('feature/demo'))
  );

  assert.deepEqual(events, ['pull:feature/demo', 'create:feature/recovery']);
  assert.deepEqual(commandContext.state.successRefreshes, [
    {
      message:
        "Created branch 'feature/recovery' from the current commit and kept the current changes there. Checkout of 'feature/demo' was cancelled.",
      options: { fetchRemoteState: false },
    },
  ]);
  assert.deepEqual(commandContext.state.commandErrors, []);
});

test('checkout discards changes and retries the pull once before checkout', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] = 'pullSelectedBranch';
  vscodeState.warningResponses.push('Discard local changes and retry');
  const events = [];
  const discardCalls = [];
  let pullAttempts = 0;

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events, {
      async getBranches() {
        return [createTrackedLocalBranch('feature/demo')];
      },
      async pullBranchChanges(repoRoot, branchName) {
        events.push(`pull:${branchName}`);
        pullAttempts += 1;
        if (pullAttempts === 1) {
          throw new Error(
            'error: Your local changes to the following files would be overwritten by pull:'
          );
        }

        return {
          branchName,
          upstreamName: `origin/${branchName}`,
          didPull: true,
          didPush: false,
          publishedUpstream: false,
        };
      },
    }),
    gitSharedMock: {
      async runGit(repoRoot, args) {
        discardCalls.push({ repoRoot, args });
        return { stdout: '', stderr: '' };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo', createTrackedLocalBranch('feature/demo'))
  );

  assert.deepEqual(events, ['pull:feature/demo', 'pull:feature/demo', 'checkout:feature/demo']);
  assert.deepEqual(discardCalls, [
    { repoRoot: '/repo', args: ['reset', '--hard', 'HEAD'] },
    { repoRoot: '/repo', args: ['clean', '-fd'] },
  ]);
  assert.equal(
    commandContext.state.successRefreshes[0].message,
    "Switched to 'feature/demo'. Pulled 'feature/demo'."
  );
});

test('checkout aborts silently when pull conflict recovery is cancelled', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] = 'pullSelectedBranch';
  vscodeState.warningResponses.push('Cancel');
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events, {
      async getBranches() {
        return [createTrackedLocalBranch('feature/demo')];
      },
      async pullBranchChanges() {
        events.push('pull:feature/demo');
        throw new Error(
          'error: Your local changes to the following files would be overwritten by pull:'
        );
      },
    }),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo', createTrackedLocalBranch('feature/demo'))
  );

  assert.deepEqual(events, ['pull:feature/demo']);
  assert.deepEqual(commandContext.state.successRefreshes, []);
  assert.deepEqual(commandContext.state.commandErrors, []);
});

test('checkout aborts a remote branch whose tracking ref was pruned by the before-checkout fetch', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] = 'fetchAllAndPruneBranches';
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout']({
    nodeType: 'remoteBranch',
    branchName: 'origin/feature/gone',
    repoRoot: '/repo',
  });

  assert.deepEqual(events, ['fetch-all-prune']);
  assert.match(
    vscodeState.warningMessages[0].message,
    /Remote branch 'origin\/feature\/gone' no longer exists after fetching\./
  );
  assert.deepEqual(commandContext.state.refreshCalls, [{ fetchRemoteState: false }]);
  assert.deepEqual(commandContext.state.successRefreshes, []);
});

test('checkout fetches a remote branch before checkout when fetch-selected is configured', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] = 'fetchSelectedBranch';
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events, {
      async getRemoteBranches() {
        return [{ name: 'origin/feature/demo', isCurrent: false, scope: 'remote' }];
      },
    }),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout']({
    nodeType: 'remoteBranch',
    branchName: 'origin/feature/demo',
    repoRoot: '/repo',
  });

  assert.deepEqual(events, ['fetch:origin/feature/demo', 'checkout-remote:origin/feature/demo']);
  assert.match(
    commandContext.state.successRefreshes[0].message,
    /Fetched 'origin\/feature\/demo'\./
  );
});

test('checkout skips pulling a remote branch without an existing local branch', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] = 'pullSelectedBranch';
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout']({
    nodeType: 'remoteBranch',
    branchName: 'origin/feature/new',
    repoRoot: '/repo',
  });

  assert.deepEqual(events, ['checkout-remote:origin/feature/new']);
  assert.match(
    commandContext.state.successRefreshes[0].message,
    /Skipped pulling 'origin\/feature\/new' because local branch 'feature\/new' does not exist yet\./
  );
});

test('checkout runs the before-checkout fetch only once across conflict-recovery retries', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] = 'fetchAllBranches';
  vscodeState.warningResponses.push('Discard local changes and switch');
  const events = [];
  let checkoutAttempts = 0;

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events, {
      async checkoutBranch(repoRoot, branchName) {
        events.push(`checkout:${branchName}`);
        checkoutAttempts += 1;
        if (checkoutAttempts === 1) {
          throw new Error(
            'error: Your local changes to the following files would be overwritten by checkout:'
          );
        }
      },
    }),
    gitSharedMock: {
      async runGit() {
        return { stdout: '', stderr: '' };
      },
    },
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo')
  );

  assert.deepEqual(events, ['fetch-all', 'checkout:feature/demo', 'checkout:feature/demo']);
  assert.equal(
    commandContext.state.successRefreshes[0].message,
    "Switched to 'feature/demo'. Fetched all remotes."
  );
});

test('checkout skips the after-checkout prune prompt when no missing-upstream branches remain', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.afterCheckoutPruneMissingUpstreamBranches'] = true;
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events, {
      async getBranches() {
        return [createTrackedLocalBranch('feature/demo', { isCurrent: true })];
      },
    }),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo', createTrackedLocalBranch('feature/demo'))
  );

  assert.deepEqual(events, ['checkout:feature/demo']);
  assert.deepEqual(vscodeState.warningMessages, []);
  assert.deepEqual(commandContext.state.successRefreshes, [
    { message: "Switched to 'feature/demo'.", options: { fetchRemoteState: false } },
  ]);
});

test('checkout prunes missing-upstream branches after checkout but skips protected and current branches', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.afterCheckoutPruneMissingUpstreamBranches'] = true;
  vscodeState.warningResponses.push('Prune');
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events, {
      async getBranches() {
        return [
          createTrackedLocalBranch('feature/demo', {
            isCurrent: true,
            upstreamMissing: true,
          }),
          createTrackedLocalBranch('feature/stale', { upstreamMissing: true }),
          createTrackedLocalBranch('main', { upstreamMissing: true }),
        ];
      },
    }),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo', createTrackedLocalBranch('feature/demo'))
  );

  assert.deepEqual(events, ['checkout:feature/demo', 'delete:feature/stale:true']);
  assert.match(vscodeState.warningMessages[0].message, /Prune 1 local branch with missing upstreams\?/);
  assert.match(vscodeState.warningMessages[0].message, /Targets: feature\/stale/);
  assert.match(vscodeState.warningMessages[0].message, /Protected branch will be skipped: main/);
  assert.match(
    vscodeState.warningMessages[0].message,
    /Current branch will be skipped: feature\/demo/
  );
  assert.equal(
    commandContext.state.successRefreshes[0].message,
    "Switched to 'feature/demo'. Pruned 1 local branch with missing upstreams. Skipped protected branch: main. Skipped current branch: feature/demo."
  );
});

test('checkout keeps the switch and skips deletions when the after-checkout prune prompt is declined', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.afterCheckoutPruneMissingUpstreamBranches'] = true;
  vscodeState.warningResponses.push('Cancel');
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events, {
      async getBranches() {
        return [
          createTrackedLocalBranch('feature/demo', { isCurrent: true }),
          createTrackedLocalBranch('feature/stale', { upstreamMissing: true }),
        ];
      },
    }),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo', createTrackedLocalBranch('feature/demo'))
  );

  assert.deepEqual(events, ['checkout:feature/demo']);
  assert.equal(
    commandContext.state.successRefreshes[0].message,
    "Switched to 'feature/demo'. Cancelled pruning local branches with missing upstreams."
  );
});

test('double-click activation runs the configured before-checkout fetch', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] = 'fetchAllBranches';
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events),
  });
  commandContext.context.activationTracker.shouldCheckout = () => true;

  await vscodeState.registeredCommands['gitBranchesPanel.activateBranchItem'](
    createLocalCheckoutItem('feature/demo')
  );

  assert.deepEqual(events, ['fetch-all', 'checkout:feature/demo']);
});

test('checkout falls back to the legacy flow for an unknown before-checkout action value', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] = 'bogusAction';
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo')
  );

  assert.deepEqual(events, ['checkout:feature/demo']);
  assert.deepEqual(commandContext.state.loadingTitles, []);
  assert.deepEqual(commandContext.state.successRefreshes, [
    { message: "Switched to 'feature/demo'.", options: { fetchRemoteState: false } },
  ]);
});

test('checkout fetches all remotes with pruning and pulls the selected branch before checkout when combined', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] =
    'fetchAllAndPruneBranchesAndPullSelectedBranch';
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events, {
      async getBranches() {
        return [createTrackedLocalBranch('feature/demo')];
      },
    }),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo', createTrackedLocalBranch('feature/demo'))
  );

  assert.deepEqual(events, ['fetch-all-prune', 'pull:feature/demo', 'checkout:feature/demo']);
  assert.deepEqual(commandContext.state.loadingTitles, [
    "Fetching and pruning remotes, then pulling 'feature/demo'…",
  ]);
  assert.equal(
    commandContext.state.successRefreshes[0].message,
    "Switched to 'feature/demo'. Fetched all remotes and pruned deleted refs. Pulled 'feature/demo'."
  );
});

test('checkout aborts after the combined fetch when the pull fails', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] =
    'fetchAllAndPruneBranchesAndPullSelectedBranch';
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events, {
      async getBranches() {
        return [createTrackedLocalBranch('feature/demo')];
      },
      async pullBranchChanges() {
        events.push('pull:feature/demo');
        throw new Error('diverged');
      },
    }),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo', createTrackedLocalBranch('feature/demo'))
  );

  assert.deepEqual(events, ['fetch-all-prune', 'pull:feature/demo']);
  assert.deepEqual(commandContext.state.commandErrors, [
    { prefix: "Failed to pull 'feature/demo' before checkout", message: 'diverged' },
  ]);
  assert.deepEqual(commandContext.state.successRefreshes, []);
});

test('checkout still pulls after a combined fetch failure and reports both in the success message', async () => {
  const vscodeState = createVscodeState();
  vscodeState.configurationValues['checkout.beforeCheckoutAction'] =
    'fetchAllAndPruneBranchesAndPullSelectedBranch';
  const events = [];

  const { commandContext } = createBranchCommandsModule({
    vscodeState,
    validateSpy: [],
    gitMock: createCheckoutHookGitMock(events, {
      async fetchRemoteState() {
        events.push('fetch-all-prune');
        throw new Error('Network unreachable');
      },
      async getBranches() {
        return [createTrackedLocalBranch('feature/demo')];
      },
    }),
  });

  await vscodeState.registeredCommands['gitBranchesPanel.checkout'](
    createLocalCheckoutItem('feature/demo', createTrackedLocalBranch('feature/demo'))
  );

  assert.deepEqual(events, ['fetch-all-prune', 'pull:feature/demo', 'checkout:feature/demo']);
  assert.equal(
    commandContext.state.successRefreshes[0].message,
    "Switched to 'feature/demo'. Before-checkout fetch failed: Network unreachable. Pulled 'feature/demo'."
  );
  assert.deepEqual(commandContext.state.commandErrors, []);
});
