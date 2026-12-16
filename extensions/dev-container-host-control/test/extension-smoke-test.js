const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');

const extension = require('../extension.js');
const extensionPackage = require('../package.json');

assert.equal(typeof extension.activate, 'function');
assert.equal(typeof extension.deactivate, 'function');
assert.equal(typeof extension.__test.parseWorktreeListPorcelainZero, 'function');
assert.equal(typeof extension.__test.sanitizeBranchNameForPathSegment, 'function');
assert.equal(typeof extension.__test.getDefaultWorktreePath, 'function');
assert.equal(typeof extension.__test.pathIsInsideDirectory, 'function');
assert.equal(typeof extension.__test.getDevContainerWorkspaceLaneItems, 'function');
assert.equal(typeof extension.__test.getSelectableWorktreeItems, 'function');
assert.equal(typeof extension.__test.requireDevContainerCheckout, 'function');
assert.equal(typeof extension.__test.resolveTargetWorktreePathInput, 'function');

const commandContributions = extensionPackage.contributes.commands;
const openWorkspaceCommandContribution = commandContributions.find((commandContribution) =>
  commandContribution.command === 'devContainerHostControl.openDevContainerWorkspace');
const openWorktreeCommandContribution = commandContributions.find((commandContribution) =>
  commandContribution.command === 'devContainerHostControl.openDevContainerWorktree');

assert.equal(openWorkspaceCommandContribution.category, 'Dev Containers');
assert.equal(openWorkspaceCommandContribution.title, 'Prepare Dev Container Workspace Folder');
assert.equal(openWorktreeCommandContribution.category, 'Dev Containers');
assert.equal(openWorktreeCommandContribution.title, 'Prepare New or Existing Worktree for Dev Container');

const defaultWorkspaceLaneLabels = extension.__test.getDevContainerWorkspaceLaneItems(true)
  .map((workspaceLaneItem) => workspaceLaneItem.label);
const worktreeOnlyWorkspaceLaneLabels = extension.__test.getDevContainerWorkspaceLaneItems(false)
  .map((workspaceLaneItem) => workspaceLaneItem.label);

assert.deepEqual(defaultWorkspaceLaneLabels, [
  '$(folder-opened) Current checkout',
  '$(add) New worktree',
  '$(list-tree) Existing worktree',
]);

assert.deepEqual(worktreeOnlyWorkspaceLaneLabels, [
  '$(add) New worktree',
  '$(list-tree) Existing worktree',
]);

vscode.__test.resetTestState();
const extensionContext = { subscriptions: [] };
extension.activate(extensionContext);

const registeredCommandNames = vscode.__test.registeredCommands
  .map((registeredCommand) => registeredCommand.command);

assert.ok(registeredCommandNames.includes('devContainerHostControl.openDevContainerWorkspace'));
assert.ok(registeredCommandNames.includes('devContainerHostControl.openDevContainerWorktree'));

for (const subscription of extensionContext.subscriptions) {
  subscription.dispose?.();
}

vscode.__test.resetTestState();

const worktreeListOutput = [
  'worktree /repo/checkout',
  'HEAD 1111111111111111111111111111111111111111',
  'branch refs/heads/main',
  '',
  'worktree /repo/worktrees/feature-one',
  'HEAD 2222222222222222222222222222222222222222',
  'branch refs/heads/feature/one',
  '',
  'worktree /repo/worktrees/detached',
  'HEAD 3333333333333333333333333333333333333333',
  'detached',
  '',
].join('\0');

const worktreeRecords = extension.__test.parseWorktreeListPorcelainZero(worktreeListOutput);

assert.equal(worktreeRecords.length, 3);
assert.equal(worktreeRecords[0].path, '/repo/checkout');
assert.equal(worktreeRecords[0].branchName, 'main');
assert.equal(worktreeRecords[1].branchName, 'feature/one');
assert.equal(worktreeRecords[2].isDetached, true);

assert.equal(
  extension.__test.sanitizeBranchNameForPathSegment('feature/worktree picker'),
  'feature-worktree-picker');

const repositoryRootPath = path.join('/repo', 'checkout');
assert.equal(
  extension.__test.getDefaultWorktreePath(repositoryRootPath, 'feature/worktree picker'),
  path.join('/repo', 'checkout-worktrees', 'feature-worktree-picker'));

assert.equal(
  extension.__test.pathIsInsideDirectory(path.join('/repo', 'checkout', 'nested'), repositoryRootPath),
  true);

assert.equal(
  extension.__test.pathIsInsideDirectory(path.join('/repo', 'worktrees', 'feature'), repositoryRootPath),
  false);

const homeDirectoryPath = path.join('/home', 'developer');

assert.equal(
  extension.__test.resolveTargetWorktreePathInput('/tmp/worktrees/feature', repositoryRootPath, homeDirectoryPath),
  path.resolve('/tmp/worktrees/feature'));

assert.equal(
  extension.__test.resolveTargetWorktreePathInput('worktrees/feature', repositoryRootPath, homeDirectoryPath),
  path.join('/repo', 'worktrees', 'feature'));

assert.equal(
  extension.__test.resolveTargetWorktreePathInput('~/worktrees/feature', repositoryRootPath, homeDirectoryPath),
  path.join(homeDirectoryPath, 'worktrees', 'feature'));

const selectableWorktreeItems = extension.__test.getSelectableWorktreeItems(
  repositoryRootPath,
  [
    { path: repositoryRootPath, branchName: 'main' },
    { path: '/repo/worktrees/feature', branchName: 'feature/worktree' },
    { path: '/repo/worktrees/stale', branchName: 'feature/stale', isPrunable: true },
    { path: '/repo/worktrees/bare', branchName: 'feature/bare', isBare: true },
    { path: '/repo/worktrees/missing', branchName: 'feature/missing' },
  ],
  {
    includeCurrentCheckout: false,
    pathExistsSync: (candidatePath) => candidatePath !== '/repo/worktrees/missing',
    hasDevelopmentContainerConfigSync: (candidatePath) => candidatePath === '/repo/worktrees/feature',
  });

assert.deepEqual(
  selectableWorktreeItems.map((worktreeItem) => worktreeItem.worktreePath),
  ['/repo/worktrees/feature']);

assert.throws(
  () => extension.__test.requireDevContainerCheckout('/repo/not-a-dev-container-checkout', {
    pathExistsSync: () => false,
  }),
  /Open a local checkout with a .devcontainer\/devcontainer.json configuration/u);

async function runWithMockedExecFile(commandResults, callback) {
  const originalExecFile = childProcess.execFile;
  const executedProcessCommands = [];

  childProcess.execFile = (executablePath, executableArguments, options, processCallback) => {
    executedProcessCommands.push({ executablePath, executableArguments, options });
    const commandResult = typeof commandResults === 'function'
      ? commandResults(executablePath, executableArguments, options)
      : commandResults.shift();

    if (!commandResult) {
      processCallback(new Error(`No mocked command result for ${executablePath} ${executableArguments.join(' ')}`), '', '');
      return undefined;
    }

    processCallback(commandResult.error ?? null, commandResult.stdout ?? '', commandResult.stderr ?? '');
    return undefined;
  };

  try {
    await callback(executedProcessCommands);
  } finally {
    childProcess.execFile = originalExecFile;
  }
}

function createDevContainerCheckout(repositoryPath) {
  fs.mkdirSync(path.join(repositoryPath, '.devcontainer'), { recursive: true });
  fs.writeFileSync(path.join(repositoryPath, '.devcontainer', 'devcontainer.json'), '{}');
}

async function runCommandFlowTests() {
  const temporaryRepositoryPath = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-container-host-control-'));
  const temporaryRepositoryParentPath = path.dirname(temporaryRepositoryPath);
  const temporaryWorktreePath = path.join(temporaryRepositoryParentPath, 'worktrees', 'feature-flow');
  const temporaryMissingWorktreePath = path.join(temporaryRepositoryParentPath, 'worktrees', 'missing-flow');

  try {
    createDevContainerCheckout(temporaryRepositoryPath);
    createDevContainerCheckout(temporaryWorktreePath);

    vscode.__test.resetTestState();
    vscode.__test.setWorkspaceFolders([{ uri: vscode.Uri.file(temporaryRepositoryPath) }]);
    const workspaceCommandContext = { subscriptions: [] };
    extension.activate(workspaceCommandContext);

    const workspaceCommand = vscode.__test.registeredCommands.find((registeredCommand) =>
      registeredCommand.command === 'devContainerHostControl.openDevContainerWorkspace');

    await runWithMockedExecFile([
      { stdout: `${temporaryRepositoryPath}\n` },
      { stdout: [
        `worktree ${temporaryRepositoryPath}`,
        'HEAD 1111111111111111111111111111111111111111',
        'branch refs/heads/main',
        '',
      ].join('\0') },
    ], async () => {
      await workspaceCommand.callback();

      assert.ok(vscode.__test.quickPickCalls.some((quickPickCall) =>
        quickPickCall.options.title === 'Prepare Dev Container Workspace Folder'));
    });

    for (const subscription of workspaceCommandContext.subscriptions) {
      subscription.dispose?.();
    }

    vscode.__test.resetTestState();
    vscode.__test.setWorkspaceFolders([{ uri: vscode.Uri.file(temporaryRepositoryPath) }]);
    const commandContext = { subscriptions: [] };
    extension.activate(commandContext);

    const worktreeCommand = vscode.__test.registeredCommands.find((registeredCommand) =>
      registeredCommand.command === 'devContainerHostControl.openDevContainerWorktree');

    vscode.__test.queueQuickPickSelection('$(list-tree) Existing worktree');
    vscode.__test.queueQuickPickSelection(temporaryWorktreePath);

    await runWithMockedExecFile([
      { stdout: `${temporaryRepositoryPath}\n` },
      { stdout: [
        `worktree ${temporaryRepositoryPath}`,
        'HEAD 1111111111111111111111111111111111111111',
        'branch refs/heads/main',
        '',
        `worktree ${temporaryWorktreePath}`,
        'HEAD 2222222222222222222222222222222222222222',
        'branch refs/heads/feature/flow',
        '',
        `worktree ${temporaryMissingWorktreePath}`,
        'HEAD 3333333333333333333333333333333333333333',
        'branch refs/heads/feature/missing',
        'prunable gitdir file points to missing location',
        '',
      ].join('\0') },
      { stdout: 'devcontainer 0.80.0\n' },
      { stdout: '{"outcome":"success"}\n' },
    ], async (executedProcessCommands) => {
      await worktreeCommand.callback();

      const existingWorktreePickerCall = vscode.__test.quickPickCalls.find((quickPickCall) =>
        quickPickCall.items.some((worktreeItem) => typeof worktreeItem.worktreePath === 'string'));

      assert.ok(existingWorktreePickerCall);
      assert.deepEqual(
        existingWorktreePickerCall.items.map((worktreeItem) => worktreeItem.worktreePath),
        [temporaryWorktreePath]);

      assert.ok(executedProcessCommands.some((processCommand) =>
        processCommand.executablePath === 'devcontainer'
        && processCommand.executableArguments.join(' ') === `up --workspace-folder ${temporaryWorktreePath}`));

      assert.equal(vscode.__test.executedCommands.length, 1);
      assert.equal(vscode.__test.executedCommands[0].command, 'vscode.openFolder');
      assert.equal(vscode.__test.executedCommands[0].args[0].fsPath, temporaryWorktreePath);
      assert.deepEqual(vscode.__test.executedCommands[0].args[1], { forceNewWindow: true });

      assert.ok(vscode.__test.informationMessages.some((message) =>
        message.includes('Opening the prepared local folder')));
    });

    for (const subscription of commandContext.subscriptions) {
      subscription.dispose?.();
    }

    vscode.__test.resetTestState();
    vscode.__test.setWorkspaceFolders([{ uri: vscode.Uri.file(temporaryRepositoryParentPath) }]);
    const nonDevContainerCommandContext = { subscriptions: [] };
    extension.activate(nonDevContainerCommandContext);

    const nonDevContainerWorktreeCommand = vscode.__test.registeredCommands.find((registeredCommand) =>
      registeredCommand.command === 'devContainerHostControl.openDevContainerWorktree');

    await runWithMockedExecFile([
      { stdout: `${temporaryRepositoryParentPath}\n` },
    ], async (executedProcessCommands) => {
      await nonDevContainerWorktreeCommand.callback();

      assert.equal(executedProcessCommands.length, 1);
      assert.deepEqual(vscode.__test.executedCommands, []);
      assert.ok(vscode.__test.errorMessages.some((message) =>
        message.includes('Open a local checkout')));
    });

    for (const subscription of nonDevContainerCommandContext.subscriptions) {
      subscription.dispose?.();
    }
  } finally {
    fs.rmSync(temporaryRepositoryPath, { recursive: true, force: true });
    fs.rmSync(path.join(temporaryRepositoryParentPath, 'worktrees'), { recursive: true, force: true });
  }
}

async function runAndroidDeviceSelectionTests() {
  const temporarySdkPath = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-container-host-control-sdk-'));
  const originalAndroidHome = process.env.ANDROID_HOME;
  const originalAndroidSdkRoot = process.env.ANDROID_SDK_ROOT;

  const readyPhysicalDevicesOutput = [
    'List of devices attached',
    'd94abf0c device usb:4-3 product:OnePlus7T model:HD1901 device:OnePlus7T transport_id:1',
    '',
  ].join('\n');
  const unauthorizedPhysicalDevicesOutput = [
    'List of devices attached',
    'd94abf0c unauthorized usb:4-3 product:OnePlus7T model:HD1901 device:OnePlus7T transport_id:1',
    '',
  ].join('\n');
  const avdListOutput = [
    'Available Android Virtual Devices:',
    '    Name: MAUI_Emulator_API_36',
    '    Target: Google APIs (Google Inc.)',
    '    API level: 36',
    '',
    '    Name: Pixel-Api35',
    '    Target: Google APIs (Google Inc.)',
    '    API level: 35',
    '',
  ].join('\n');

  function androidExecResults(devicesOutput, avdList = avdListOutput, avdNames = 'MAUI_Emulator_API_36\nPixel-Api35\n') {
    return (executablePath, executableArguments) => {
      const joinedArgs = executableArguments.join(' ');

      if (joinedArgs === 'devices -l' || joinedArgs === 'devices') {
        return { stdout: devicesOutput };
      }

      if (joinedArgs === 'list avd') {
        return { stdout: avdList };
      }

      if (joinedArgs === '-list-avds') {
        return { stdout: avdNames };
      }

      return { stdout: '' };
    };
  }

  try {
    fs.mkdirSync(path.join(temporarySdkPath, 'platform-tools'), { recursive: true });
    fs.mkdirSync(path.join(temporarySdkPath, 'cmdline-tools', 'latest', 'bin'), { recursive: true });
    fs.mkdirSync(path.join(temporarySdkPath, 'emulator'), { recursive: true });
    fs.writeFileSync(path.join(temporarySdkPath, 'platform-tools', 'adb'), '');
    fs.writeFileSync(path.join(temporarySdkPath, 'cmdline-tools', 'latest', 'bin', 'avdmanager'), '');
    fs.writeFileSync(path.join(temporarySdkPath, 'emulator', 'emulator'), '');
    process.env.ANDROID_HOME = temporarySdkPath;
    delete process.env.ANDROID_SDK_ROOT;

    assert.equal(typeof extension.__test.parseAdbDevices, 'function');
    assert.equal(typeof extension.__test.choosePreferredInstallTarget, 'function');

    const parsedReadyDevices = extension.__test.parseAdbDevices(readyPhysicalDevicesOutput);
    assert.deepEqual(parsedReadyDevices, [
      { serialNumber: 'd94abf0c', state: 'device', transport: '1', productModel: 'HD1901' },
    ]);

    const parsedUnauthorizedDevices = extension.__test.parseAdbDevices(unauthorizedPhysicalDevicesOutput);
    assert.equal(parsedUnauthorizedDevices[0].state, 'unauthorized');

    assert.equal(
      extension.__test.choosePreferredInstallTarget([
        { serialNumber: 'emulator-5554', state: 'device' },
        { serialNumber: 'd94abf0c', state: 'device' },
      ]).serialNumber,
      'd94abf0c');
    assert.equal(
      extension.__test.choosePreferredInstallTarget([
        { serialNumber: 'emulator-5554', state: 'device' },
      ]).serialNumber,
      'emulator-5554');

    // findReadyDevice uses the same ordering: a first-listed ready emulator
    // must not mask a ready physical phone in the caller's log/skip decision.
    assert.equal(typeof extension.__test.findReadyDevice, 'function');
    assert.equal(
      extension.__test.findReadyDevice([
        { serialNumber: 'emulator-5554', state: 'device' },
        { serialNumber: 'd94abf0c', state: 'device' },
      ]).serialNumber,
      'd94abf0c');
    assert.equal(
      extension.__test.findReadyDevice([
        { serialNumber: 'emulator-5554', state: 'device' },
      ]).serialNumber,
      'emulator-5554');

    // A ready physical phone auto-satisfies "start emulator if needed" — no picker.
    vscode.__test.resetTestState();
    const readyPhoneContext = { subscriptions: [] };
    extension.activate(readyPhoneContext);
    const readyPhoneCommand = vscode.__test.registeredCommands.find((registeredCommand) =>
      registeredCommand.command === 'devContainerHostControl.startEmulatorIfNeeded');

    await runWithMockedExecFile(androidExecResults(readyPhysicalDevicesOutput), async (executedProcessCommands) => {
      await readyPhoneCommand.callback();

      assert.equal(vscode.__test.quickPickCalls.length, 0);
      assert.ok(executedProcessCommands.some((processCommand) =>
        processCommand.executableArguments.join(' ') === 'kill-server'));
    });

    for (const subscription of readyPhoneContext.subscriptions) {
      subscription.dispose?.();
    }

    // A connected but not-yet-authorized phone is visible in the picker instead of
    // being silently ignored in favor of AVDs; selecting it explains the USB
    // debugging state instead of spawning an emulator.
    vscode.__test.resetTestState();
    const unauthorizedPhoneContext = { subscriptions: [] };
    extension.activate(unauthorizedPhoneContext);
    const startEmulatorCommand = vscode.__test.registeredCommands.find((registeredCommand) =>
      registeredCommand.command === 'devContainerHostControl.startEmulator');

    vscode.__test.queueQuickPickSelection((items) =>
      items.find((item) => typeof item.label === 'string' && item.label.includes('d94abf0c')));

    await runWithMockedExecFile(androidExecResults(unauthorizedPhysicalDevicesOutput), async (executedProcessCommands) => {
      await startEmulatorCommand.callback();

      assert.equal(vscode.__test.quickPickCalls.length, 1);
      assert.ok(vscode.__test.quickPickCalls[0].items.some((item) =>
        typeof item.label === 'string' && item.label.includes('d94abf0c')));
      assert.ok(vscode.__test.warningMessages.some((warningMessage) =>
        warningMessage.message.includes('USB debugging')));
      assert.ok(!executedProcessCommands.some((processCommand) =>
        processCommand.executableArguments.includes('-avd')));
    });

    for (const subscription of unauthorizedPhoneContext.subscriptions) {
      subscription.dispose?.();
    }

    // Via "start emulator if needed": an unauthorized phone that never becomes
    // ready during polling must surface in the picker even when exactly one AVD
    // is configured — the single-AVD auto-select must not bypass it and start
    // the emulator anyway.
    vscode.__test.resetTestState();
    const pollingPhoneContext = { subscriptions: [] };
    extension.activate(pollingPhoneContext);
    const startEmulatorIfNeededCommand = vscode.__test.registeredCommands.find((registeredCommand) =>
      registeredCommand.command === 'devContainerHostControl.startEmulatorIfNeeded');

    vscode.__test.queueQuickPickSelection((items) =>
      items.find((item) => typeof item.label === 'string' && item.label.includes('d94abf0c')));

    const singleAvdListOutput = [
      'Available Android Virtual Devices:',
      '    Name: MAUI_Emulator_API_36',
      '    Target: Google APIs (Google Inc.)',
      '    API level: 36',
      '',
    ].join('\n');

    await runWithMockedExecFile(
      androidExecResults(unauthorizedPhysicalDevicesOutput, singleAvdListOutput, 'MAUI_Emulator_API_36\n'),
      async (executedProcessCommands) => {
        await startEmulatorIfNeededCommand.callback();

        assert.equal(vscode.__test.quickPickCalls.length, 1);
        assert.ok(vscode.__test.quickPickCalls[0].items.some((item) =>
          typeof item.label === 'string' && item.label.includes('d94abf0c')));
        assert.ok(!executedProcessCommands.some((processCommand) =>
          processCommand.executableArguments.includes('-avd')));
      });

    for (const subscription of pollingPhoneContext.subscriptions) {
      subscription.dispose?.();
    }

    // Via "Start an emulator anyway": a connected-but-not-ready phone must
    // not dead-end the picker — choosing the escape hatch and then an AVD
    // starts that emulator.
    vscode.__test.resetTestState();
    const anywayPhoneContext = { subscriptions: [] };
    extension.activate(anywayPhoneContext);
    const anywayStartEmulatorCommand = vscode.__test.registeredCommands.find((registeredCommand) =>
      registeredCommand.command === 'devContainerHostControl.startEmulator');

    vscode.__test.queueQuickPickSelection((items) =>
      items.find((item) => item.label === 'Start an emulator anyway'));
    vscode.__test.queueQuickPickSelection((items) =>
      items.find((item) => item.label === 'MAUI_Emulator_API_36'));

    // The boot poll uses plain `adb devices`; report the freshly booted
    // emulator there (the picker-path `devices -l` still shows only the
    // unauthorized phone) so the test does not wait out the startup timeout.
    const anywayExecResults = (executablePath, executableArguments) => {
      if (executableArguments.join(' ') === 'devices') {
        return { stdout: 'List of devices attached\nemulator-5554\tdevice\n' };
      }

      return androidExecResults(unauthorizedPhysicalDevicesOutput)(executablePath, executableArguments);
    };

    await runWithMockedExecFile(anywayExecResults, async (executedProcessCommands) => {
      await anywayStartEmulatorCommand.callback();

      assert.equal(vscode.__test.quickPickCalls.length, 2);
      assert.ok(vscode.__test.quickPickCalls[0].items.some((item) =>
        item.label === 'Start an emulator anyway'));
      assert.ok(!vscode.__test.warningMessages.some((warningMessage) =>
        warningMessage.message.includes('USB debugging')));
      assert.ok(executedProcessCommands.some((processCommand) =>
        processCommand.executableArguments.join(' ') === 'kill-server'));
    });

    for (const subscription of anywayPhoneContext.subscriptions) {
      subscription.dispose?.();
    }

    // Spawn assertions: the fake emulator binary records its argv, proving
    // the "-avd <name>" spawn shape; a non-executable emulator binary must
    // fail fast via the spawn error event instead of waiting out the boot
    // poll interval/timeout.
    const emulatorBinaryPath = path.join(temporarySdkPath, 'emulator', 'emulator');
    const emulatorArgsLogPath = path.join(temporarySdkPath, 'emulator', 'emulator-args.txt');
    const spawnExecResults = (executablePath, executableArguments) => {
      const joinedArgs = executableArguments.join(' ');

      if (joinedArgs === 'devices -l') {
        return { stdout: 'List of devices attached\n' };
      }

      if (joinedArgs === 'devices') {
        return { stdout: 'List of devices attached\nemulator-5554\tdevice\n' };
      }

      return androidExecResults(readyPhysicalDevicesOutput)(executablePath, executableArguments);
    };

    fs.writeFileSync(
      emulatorBinaryPath,
      '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$(dirname "$0")/emulator-args.txt"\nsleep 5\n');
    fs.chmodSync(emulatorBinaryPath, 0o755);

    vscode.__test.resetTestState();
    const spawnArgsContext = { subscriptions: [] };
    extension.activate(spawnArgsContext);
    const spawnArgsCommand = vscode.__test.registeredCommands.find((registeredCommand) =>
      registeredCommand.command === 'devContainerHostControl.startEmulator');

    vscode.__test.queueQuickPickSelection((items) =>
      items.find((item) => item.label === 'MAUI_Emulator_API_36'));

    await runWithMockedExecFile(spawnExecResults, async () => {
      await spawnArgsCommand.callback();

      assert.ok(fs.existsSync(emulatorArgsLogPath), 'fake emulator was not spawned');
      assert.ok(
        fs.readFileSync(emulatorArgsLogPath, 'utf8').includes('-avd MAUI_Emulator_API_36'),
        'emulator was not spawned with the expected -avd argument');
    });

    for (const subscription of spawnArgsContext.subscriptions) {
      subscription.dispose?.();
    }

    // Spawn failure: a non-executable emulator binary errors immediately;
    // the flow must surface that and return well before one 3s poll interval
    // (let alone the 90s startup timeout) elapses.
    fs.writeFileSync(emulatorBinaryPath, '');
    fs.chmodSync(emulatorBinaryPath, 0o644);

    vscode.__test.resetTestState();
    const spawnFailureContext = { subscriptions: [] };
    extension.activate(spawnFailureContext);
    const spawnFailureCommand = vscode.__test.registeredCommands.find((registeredCommand) =>
      registeredCommand.command === 'devContainerHostControl.startEmulator');

    vscode.__test.queueQuickPickSelection((items) =>
      items.find((item) => item.label === 'MAUI_Emulator_API_36'));

    await runWithMockedExecFile(spawnExecResults, async (executedProcessCommands) => {
      await spawnFailureCommand.callback();

      // Ordering, not wall-clock: the spawn failure must surface (error
      // message recorded) before the command completes, after at most
      // the pre-spawn device listing plus the single failure-race
      // re-list — never a repeated boot poll. A slow or loaded machine
      // cannot flake this the way an elapsed-time bound can.
      assert.ok(vscode.__test.errorMessages.some((message) =>
        message.includes("Failed to start emulator 'MAUI_Emulator_API_36'")));
      const adbDevicesCallCount = executedProcessCommands.filter((processCommand) =>
        processCommand.executableArguments.join(' ') === 'devices').length;
      assert.ok(
        adbDevicesCallCount <= 2,
        `expected at most the pre-spawn listing plus one failure-race re-list, got ${adbDevicesCallCount} adb devices calls`);
    });

    for (const subscription of spawnFailureContext.subscriptions) {
      subscription.dispose?.();
    }
  } finally {
    if (originalAndroidHome === undefined) {
      delete process.env.ANDROID_HOME;
    } else {
      process.env.ANDROID_HOME = originalAndroidHome;
    }

    if (originalAndroidSdkRoot === undefined) {
      delete process.env.ANDROID_SDK_ROOT;
    } else {
      process.env.ANDROID_SDK_ROOT = originalAndroidSdkRoot;
    }

    fs.rmSync(temporarySdkPath, { recursive: true, force: true });
  }
}

async function runEmulatorSpawnRaceTests() {
  const { EventEmitter } = require('node:events');

  assert.equal(typeof extension.__test.pollUntilEmulatorBooted, 'function');
  assert.equal(typeof extension.__test.trackEmulatorSpawnFailure, 'function');

  // Failure races boot: the spawn failure is recorded first, but the
  // device is already online — the found device must win over the
  // failure (one re-list, no boot-poll wait).
  const racedProcess = new EventEmitter();
  const racedLines = [];
  const racedTracker = extension.__test.trackEmulatorSpawnFailure(
    racedProcess, '/fake/emulator', { appendLine: (line) => racedLines.push(line) });
  racedProcess.emit('exit', 1, null);
  assert.ok(racedTracker.getFailure(), 'spawn failure should be recorded before the race');

  await runWithMockedExecFile(
    (_executablePath, executableArguments) => executableArguments.join(' ') === 'devices'
      ? { stdout: 'List of devices attached\nemulator-5554\tdevice\n' }
      : { stdout: '' },
    async () => {
      const racedDevice = await extension.__test.pollUntilEmulatorBooted(
        'adb',
        'MAUI_Emulator_API_36',
        { appendLine: (line) => racedLines.push(line) },
        new Set(),
        racedTracker);

      assert.equal(racedDevice?.serialNumber, 'emulator-5554');
    });

  // Late exit after success: once the boot succeeded, an emulator-process
  // exit must not be recorded as a spawn failure.
  const lateProcess = new EventEmitter();
  const lateLines = [];
  const lateTracker = extension.__test.trackEmulatorSpawnFailure(
    lateProcess, '/fake/emulator', { appendLine: (line) => lateLines.push(line) });
  lateTracker.markSucceeded();
  lateProcess.emit('exit', 1, null);

  assert.equal(lateTracker.getFailure(), null);
  assert.ok(!lateLines.some((line) => line.includes('Failed to launch emulator process')));
}

runCommandFlowTests()
  .then(() => runAndroidDeviceSelectionTests())
  .then(() => runEmulatorSpawnRaceTests())
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
