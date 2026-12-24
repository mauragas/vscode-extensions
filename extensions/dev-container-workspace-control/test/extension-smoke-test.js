const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, test } = require('node:test');

const extension = require('../extension.js');
const vscodeMock = require('vscode');

// Sequential: cases mutate shared mock state (workspace folders, config).
describe('dev-container-workspace-control smoke', { concurrency: false }, () => {

test('synchronous helper assertions', () => {
assert.equal(typeof extension.activate, 'function');
assert.equal(typeof extension.deactivate, 'function');
assert.equal(typeof extension.__test.createDebugEntryMetadata, 'function');
assert.equal(typeof extension.__test.createDebugEntryCatalogResult, 'function');
assert.equal(typeof extension.__test.containsAndroidDeviceReadyMarker, 'function');
assert.equal(extension.__test.containsAndroidDeviceReadyMarker('Android device ready.'), true);
assert.equal(extension.__test.containsAndroidDeviceReadyMarker('Waiting for device...'), false);
// Exact-line semantics: surrounding lines and CRLF/CR separators are fine,
// but the marker embedded in a longer line (banner/prose) is not readiness.
assert.equal(extension.__test.containsAndroidDeviceReadyMarker('noise\nAndroid device ready.\nmore'), true);
assert.equal(extension.__test.containsAndroidDeviceReadyMarker('noise\r\nAndroid device ready.\r\n'), true);
assert.equal(extension.__test.containsAndroidDeviceReadyMarker('noise\rAndroid device ready.'), true);
assert.equal(extension.__test.containsAndroidDeviceReadyMarker('something said: Android device ready. today'), false);
assert.equal(extension.__test.containsAndroidDeviceReadyMarker('Android device ready. (best effort)'), false);

// Version comparison for companion auto-install: numeric core comparison,
// equality, and release > prerelease of the same core.
assert.equal(typeof extension.__test.compareExtensionVersions, 'function');
assert.equal(extension.__test.compareExtensionVersions('0.3.1', '0.3.0'), 1);
assert.equal(extension.__test.compareExtensionVersions('0.3.0', '0.3.1'), -1);
assert.equal(extension.__test.compareExtensionVersions('0.3.1', '0.3.1'), 0);
assert.equal(extension.__test.compareExtensionVersions('1.0', '1.0.0'), 0);
assert.equal(extension.__test.compareExtensionVersions('2.0.0', '10.0.0'), -1);
assert.equal(extension.__test.compareExtensionVersions('1.0.0-beta', '1.0.0'), -1);
assert.equal(extension.__test.compareExtensionVersions('1.0.0', '1.0.0-beta'), 1);

// Companion VSIX candidate paths: dist (publisher-prefixed) first, then the
// plain vsce name next to the extension, then the repository root; both file
// names are accepted in every location.
assert.equal(typeof extension.__test.buildHostControlVsixCandidatePaths, 'function');
assert.deepEqual(
    extension.__test.buildHostControlVsixCandidatePaths('/ws', '/sibling/extensions/dev-container-host-control', '1.2.3'),
    [
        path.join('/ws', '.devcontainer', 'dist', 'karolis-mauragas.dev-container-host-control-1.2.3.vsix'),
        path.join('/ws', '.devcontainer', 'dist', 'dev-container-host-control-1.2.3.vsix'),
        path.join('/sibling/extensions/dev-container-host-control', 'dev-container-host-control-1.2.3.vsix'),
        path.join('/sibling/extensions/dev-container-host-control', 'karolis-mauragas.dev-container-host-control-1.2.3.vsix'),
        path.join('/sibling', 'dev-container-host-control-1.2.3.vsix'),
        path.join('/sibling', 'karolis-mauragas.dev-container-host-control-1.2.3.vsix'),
    ],
);

// Endpoint probe allowlist: workspace-controlled addresses must not be able
// to target cloud metadata/link-local hosts or carry credentials.
assert.equal(typeof extension.__test.isEndpointProbeAllowed, 'function');
assert.equal(extension.__test.isEndpointProbeAllowed('http://localhost:15077'), true);
assert.equal(extension.__test.isEndpointProbeAllowed('https://example.trycloudflare.com/health'), true);
assert.equal(extension.__test.isEndpointProbeAllowed('http://169.254.169.254/latest/meta-data/'), false);
assert.equal(extension.__test.isEndpointProbeAllowed('http://metadata.google.internal/computeMetadata/v1/'), false);
assert.equal(extension.__test.isEndpointProbeAllowed('http://[fe80::1]:5037/'), false);
assert.equal(extension.__test.isEndpointProbeAllowed('http://user:pass@localhost:5258/health'), false);
assert.equal(extension.__test.isEndpointProbeAllowed('ftp://localhost:5258/health'), false);
assert.equal(extension.__test.isEndpointProbeAllowed('http://[fd00:ec2::254]/latest/meta-data/'), false);
assert.equal(extension.__test.isEndpointProbeAllowed('http://100.100.100.200/latest/meta-data/'), false);
assert.equal(extension.__test.isEndpointProbeAllowed('http://2852039166/latest/meta-data/'), false);
assert.equal(extension.__test.isEndpointProbeAllowed('http://0.0.0.0:15077/'), false);
assert.equal(extension.__test.isEndpointProbeAllowed('http://[::]/'), false);
assert.equal(extension.__test.isEndpointProbeAllowed('http://224.0.0.1/'), false);
assert.equal(extension.__test.isEndpointProbeAllowed('http://[ff02::1]/'), false);
assert.equal(extension.__test.isEndpointProbeAllowed('http://127.0.0.1:15077/'), true);
assert.equal(extension.__test.isEndpointProbeAllowed('http://[::1]:15077/'), true);
assert.equal(extension.__test.isEndpointProbeAllowed('http://172.17.0.1:15077/'), true);
assert.equal(extension.__test.isEndpointProbeAllowed(''), false);
assert.equal(extension.__test.isEndpointProbeAllowed(undefined), false);

// Packaging: the VSIX must ship only runtime files, never tests/mocks.
const workspacePackage = require('../package.json');
assert.ok(workspacePackage.files.includes('CHANGELOG.md'));
assert.ok(!workspacePackage.files.some((filePattern) => filePattern.startsWith('test')));

const debugEntryMetadata = extension.__test.createDebugEntryMetadata({
  name: ' Smoke Entry ',
  type: 'coreclr',
  presentation: { order: 20 },
  linux: { presentation: { order: 10 } },
}, 'configuration');

assert.equal(debugEntryMetadata.debugConfigurationName, 'Smoke Entry');
assert.equal(debugEntryMetadata.presentationOrder, 10);

const catalog = extension.__test.createDebugEntryCatalogResult(
  'ready',
  'ready',
  {
    name: 'Workspace',
    index: 0,
    uri: { fsPath: '/workspaces/workspace' },
  },
  [debugEntryMetadata],
  [],
);

assert.equal(Object.prototype.hasOwnProperty.call(catalog, 'workspaceFolder'), false);
assert.equal(catalog.workspaceFolderName, 'Workspace');
assert.equal(catalog.workspaceFolderPath, '/workspaces/workspace');
assert.equal(catalog.workspaceFolderIndex, 0);
assert.equal(catalog.debugEntries.length, 1);

// Bridged-install fallback scoping: missing companion falls back; an executed
// companion failing on device visibility falls back; deterministic companion
// failures (already executed, no device-visibility signal) do not.
assert.equal(typeof extension.__test.shouldFallBackToBridgedAndroidInstall, 'function');
assert.equal(extension.__test.shouldFallBackToBridgedAndroidInstall(new Error('companion not installed'), false), true);
assert.equal(extension.__test.shouldFallBackToBridgedAndroidInstall(new Error('No connected Android device found'), true), true);
assert.equal(extension.__test.shouldFallBackToBridgedAndroidInstall(new Error('adb install failed: error: no devices/emulators found'), true), true);
assert.equal(extension.__test.shouldFallBackToBridgedAndroidInstall(new Error('Android build metadata not found'), true), false);
assert.equal(extension.__test.shouldFallBackToBridgedAndroidInstall(new Error('invalid applicationId'), true), false);
// Generic adb/companion failures are NOT device-visibility failures: a
// companion that actually ran and failed this way must not fall back.
assert.equal(extension.__test.shouldFallBackToBridgedAndroidInstall(new Error('adb install failed: INSTALL_FAILED_INSUFFICIENT_STORAGE'), true), false);
assert.equal(extension.__test.shouldFallBackToBridgedAndroidInstall(new Error('adb failed to start daemon'), true), false);
assert.equal(extension.__test.shouldFallBackToBridgedAndroidInstall(new Error('Android Host Control companion is not available'), true), false);
// Command-not-found fallback is narrowed to VS Code's quoted
// command-not-registered shape: an executed companion whose adb/shell
// prints a bare "command not found" must not fall back (it would fail the
// same way through the bridge and mask the real error).
assert.equal(extension.__test.shouldFallBackToBridgedAndroidInstall(new Error("command 'devContainerHostControl.installBuiltAndroidApp' not found"), true), true);
assert.equal(extension.__test.shouldFallBackToBridgedAndroidInstall(new Error('install command not found'), true), false);
});

test('execFileAsync, bridge preflight and bridged install', async () => {
    // execFileAsync: success captures output; timeout rejects promptly with timedOut.
    assert.equal(typeof extension.__test.execFileAsync, 'function');
    const success = await extension.__test.execFileAsync('bash', ['-c', 'printf hello-from-bash']);
    assert.equal(success.stdout, 'hello-from-bash');

    await assert.rejects(
        extension.__test.execFileAsync('bash', ['-c', 'sleep 30'], { timeoutMilliseconds: 300 }),
        (error) => error.timedOut === true && /timed out after 300 ms/.test(error.message),
    );

    // A plain non-zero exit is not a timeout (elapsed-time check, not just
    // error.killed), and must not be described as one.
    await assert.rejects(
        extension.__test.execFileAsync('bash', ['-c', 'exit 3']),
        (error) => error.timedOut === false && !/timed out/.test(error.message),
    );

    // Timeout kills the whole detached process group, not just the leader:
    // a grandchild that would write a marker after 1s must never get there.
    const temporaryDirectoryPath = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-vscode-control-test-'));
    const grandchildMarkerPath = path.join(temporaryDirectoryPath, 'grandchild-survived.txt');

    try {
        await assert.rejects(
            extension.__test.execFileAsync(
                'bash',
                ['-c', '(sleep 1; touch "$0") & sleep 30', grandchildMarkerPath],
                { timeoutMilliseconds: 300 },
            ),
            (error) => error.timedOut === true,
        );
        await new Promise((resolve) => setTimeout(resolve, 1600));
        assert.equal(fs.existsSync(grandchildMarkerPath), false, 'grandchild process survived the timeout process-group kill');
    } finally {
        fs.rmSync(temporaryDirectoryPath, { recursive: true, force: true });
    }

    // Bridge preflight: best-effort by default, but propagates when the
    // caller requires it (that propagation is what makes the
    // container-ready -> host-companion fallback in the launcher reachable).
    // Reachability is injected, never probed against the real network:
    // whether a host adb server happens to be listening on this machine
    // must not change the outcome (or the ~9s of real probe retries).
    const preflightEmitter = { fire: () => undefined };
    const preflightOutputChannel = { appendLine: () => undefined, dispose: () => undefined };
    assert.equal(typeof extension.__test.runAndroidAdbBridgePreflight, 'function');
    const unreachableProbeOptions = {
        probeAndroidAdbBridgeEndpoint: async () => false,
        probeAttemptCount: 1,
        probeRetryDelayMilliseconds: 0,
    };
    await extension.__test.runAndroidAdbBridgePreflight(
        preflightEmitter, preflightOutputChannel, unreachableProbeOptions);
    await assert.rejects(
        extension.__test.runAndroidAdbBridgePreflight(
            preflightEmitter, preflightOutputChannel,
            { ...unreachableProbeOptions, throwOnFailure: true }),
        (error) => /not reachable/.test(error.message),
    );

    // Recorded-state handoff: a bridge endpoint recorded by ensure (here a
    // localhost tunnel handoff) is merged into the probe set and, when it
    // answers the adb protocol, kept byte-for-byte — never overwritten by
    // a default-host write and never deleted on the failure path.
    const preflightWorkspacePath = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-vscode-control-preflight-'));
    const previousPreflightWorkspaceFolders = vscodeMock.workspace.workspaceFolders;

    try {
        const runtimeStateDirectoryPath = path.join(preflightWorkspacePath, '.vscode', '.runtime-state');
        fs.mkdirSync(runtimeStateDirectoryPath, { recursive: true });
        const recordedStateFilePath = path.join(runtimeStateDirectoryPath, 'android-adb.json');
        const recordedStateContents = `${JSON.stringify({
            mode: 'host-adb-server',
            adbServerAddress: 'localhost',
            adbServerPort: 5037,
            source: 'ensure-android-emulator.sh',
        }, null, 2)}\n`;
        fs.writeFileSync(recordedStateFilePath, recordedStateContents);
        vscodeMock.workspace.workspaceFolders = [{ uri: { fsPath: preflightWorkspacePath } }];

        const probedEndpoints = [];
        await extension.__test.runAndroidAdbBridgePreflight(preflightEmitter, preflightOutputChannel, {
            probeAndroidAdbBridgeEndpoint: async (host, port) => {
                probedEndpoints.push(`${host}:${port}`);
                return host === 'localhost' && port === 5037;
            },
            probeAttemptCount: 1,
            probeRetryDelayMilliseconds: 0,
        });

        assert.equal(
            probedEndpoints[0], 'localhost:5037',
            'recorded bridge endpoint must be probed first');
        assert.equal(
            fs.readFileSync(recordedStateFilePath, 'utf8'), recordedStateContents,
            'a recorded endpoint that answers the adb protocol must be preserved verbatim');

        // Only state this preflight itself staled may be deleted: when no
        // candidate answers, the recorded file it already probed (first,
        // above) is stale by its own probe and is removed.
        await extension.__test.runAndroidAdbBridgePreflight(
            preflightEmitter, preflightOutputChannel, unreachableProbeOptions);
        assert.equal(
            fs.existsSync(recordedStateFilePath), false,
            'recorded bridge state probed dead by this preflight should be deleted');

        // A fresh recorded file is never deleted when a concurrent ensure
        // rewrote it during the probe (contents changed since read).
        fs.writeFileSync(recordedStateFilePath, recordedStateContents);
        const concurrentRewriteOptions = {
            probeAndroidAdbBridgeEndpoint: async () => {
                fs.writeFileSync(recordedStateFilePath, `${recordedStateContents} `);
                return false;
            },
            probeAttemptCount: 1,
            probeRetryDelayMilliseconds: 0,
        };
        await extension.__test.runAndroidAdbBridgePreflight(
            preflightEmitter, preflightOutputChannel, concurrentRewriteOptions);
        assert.equal(
            fs.existsSync(recordedStateFilePath), true,
            'state rewritten during probing must survive this preflight failure');
    } finally {
        vscodeMock.workspace.workspaceFolders = previousPreflightWorkspaceFolders;
        fs.rmSync(preflightWorkspacePath, { recursive: true, force: true });
    }

    // Bare TCP is not adb: a loopback listener that accepts but never
    // answers the framed host:devices request must fail the default
    // probe, while a fake adb smart-socket server answering OKAY +
    // length-prefixed payload must pass. Both are test-owned loopback
    // servers, so the result does not depend on the host environment.
    const net = require('node:net');
    const listenOnLoopback = (onConnection) => new Promise((resolve) => {
        const acceptedSockets = new Set();
        const server = net.createServer((socket) => {
            acceptedSockets.add(socket);
            socket.on('close', () => acceptedSockets.delete(socket));
            onConnection(socket);
        });
        server.destroyAcceptedSockets = () => {
            for (const acceptedSocket of acceptedSockets) {
                acceptedSocket.destroy();
            }
        };
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
    const silentServer = await listenOnLoopback(() => undefined);
    const fakeAdbServer = await listenOnLoopback((socket) => {
        socket.on('data', () => {
            const payload = 'emulator-5554\tdevice\n';
            socket.end(`OKAY${payload.length.toString(16).padStart(4, '0')}${payload}`);
        });
    });

    try {
        // Assert the protocol probe the preflight relies on directly:
        // state writes are gated on exactly this evidence.
        assert.equal(typeof extension.__test.probeAdbServerEndpoint, 'function');
        assert.equal(
            await extension.__test.probeAdbServerEndpoint('127.0.0.1', silentServer.address().port, 500),
            false,
            'a bare TCP listener must not pass the adb protocol probe');
        assert.equal(
            await extension.__test.probeAdbServerEndpoint('127.0.0.1', fakeAdbServer.address().port, 500),
            true,
            'an OKAY-framed host:devices response must pass the adb protocol probe');
    } finally {
        silentServer.destroyAcceptedSockets();
        fakeAdbServer.destroyAcceptedSockets();
        await new Promise((resolve) => silentServer.close(resolve));
        await new Promise((resolve) => fakeAdbServer.close(resolve));
    }

    // Companion-missing integration: no registered host-companion command
    // falls back to the container-side bridged install script, which runs
    // for real against a fake workspace script.
    const temporaryWorkspacePath = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-vscode-control-workspace-'));
    const previousWorkspaceFolders = vscodeMock.workspace.workspaceFolders;

    try {
        const fakeInstallScriptDirectoryPath = path.join(temporaryWorkspacePath, 'scripts', 'agent');
        fs.mkdirSync(fakeInstallScriptDirectoryPath, { recursive: true });
        fs.writeFileSync(
            path.join(fakeInstallScriptDirectoryPath, 'install-android-app-via-bridge.sh'),
            '#!/usr/bin/env bash\nset -euo pipefail\nprintf ran > "$(dirname "$0")/bridge-ran.txt"\n',
        );
        vscodeMock.workspace.workspaceFolders = [{ uri: { fsPath: temporaryWorkspacePath } }];

        const fallbackLines = [];
        await extension.__test.runInstallBuiltApp(
            { fire: (line) => fallbackLines.push(line) },
            { appendLine: () => undefined },
        );

        assert.equal(
            fs.existsSync(path.join(fakeInstallScriptDirectoryPath, 'bridge-ran.txt')),
            true,
            'bridged install script did not run after companion-missing fallback',
        );
        assert.ok(fallbackLines.some((line) => line.includes('Falling back to container-side bridged adb install')));
    } finally {
        vscodeMock.workspace.workspaceFolders = previousWorkspaceFolders;
        fs.rmSync(temporaryWorkspacePath, { recursive: true, force: true });
    }
});

// Privacy: browser-tab snapshots persist only tabs matching the tracked
// dashboard/web targets — unrelated editor tabs must not be written out.
test('browser tab state persists only tracked tabs', async () => {
    assert.equal(typeof extension.__test.createBrowserTabStateDocument, 'function');

    const makeTab = (label, uri) => {
        const input = new vscodeMock.TabInputText();
        input.uri = { toString: () => uri };
        return { label, input, isActive: true, isDirty: false, isPinned: false, isPreview: false };
    };

    const previousTabGroupsAll = vscodeMock.window.tabGroups.all;
    const temporaryWorkspacePath = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-vscode-control-tabs-'));

    try {
        vscodeMock.window.tabGroups.all = [{
            viewColumn: 1,
            isActive: true,
            tabs: [
                makeTab('Dashboard', 'http://localhost:15077/'),
                makeTab('Secret.cs', 'file:///workspaces/secret.cs'),
                makeTab('Workspace Web', 'http://localhost:5258/'),
            ],
        }];

        const document = await extension.__test.createBrowserTabStateDocument(temporaryWorkspacePath, 'test');
        assert.equal(document.dashboardTabIsOpen, true);
        assert.equal(document.webTabIsOpen, true);
        assert.deepEqual(
            document.tabs.map((tab) => tab.label),
            ['Dashboard', 'Workspace Web'],
            'only dashboard/web-matched tabs may be persisted',
        );
    } finally {
        vscodeMock.window.tabGroups.all = previousTabGroupsAll;
        fs.rmSync(temporaryWorkspacePath, { recursive: true, force: true });
    }
});

// Visible debug entry discovery: hidden entries are filtered, duplicates are
// reported, and ordering honors presentation order (with platform overrides).
test('visible debug entries and companion VSIX resolution', async () => {
    assert.equal(typeof extension.__test.getVisibleDebugEntries, 'function');
    assert.equal(typeof extension.__test.getVisibleDebugConfigurationDocument, 'function');

    const outputLines = [];
    const outputChannel = { appendLine: (line) => outputLines.push(line) };
    const previousWorkspaceFolders = vscodeMock.workspace.workspaceFolders;
    const previousGetConfiguration = vscodeMock.workspace.getConfiguration;

    try {
        vscodeMock.workspace.workspaceFolders = [];
        const unavailableCatalog = await extension.__test.getVisibleDebugEntries(outputChannel);
        assert.equal(unavailableCatalog.status, 'unavailable');
        assert.equal(unavailableCatalog.debugEntries.length, 0);

        vscodeMock.workspace.workspaceFolders = [
            { name: 'Workspace', index: 0, uri: { fsPath: '/workspaces/workspace' } },
        ];
        vscodeMock.workspace.getConfiguration = () => ({
            get: (key, fallback) => {
                if (key === 'configurations') {
                    return [
                        { name: 'Later Entry', type: 'coreclr', presentation: { order: 20 } },
                        { name: 'Hidden Entry', type: 'coreclr', presentation: { hidden: true } },
                        { name: 'Earlier Entry', type: 'coreclr', presentation: { order: 10 } },
                        { name: 'Earlier Entry', type: 'coreclr', presentation: { order: 11 } },
                    ];
                }

                if (key === 'compounds') {
                    return [{ name: 'Whole Stack', presentation: { order: 5 } }];
                }

                return fallback;
            },
        });

        const catalog = await extension.__test.getVisibleDebugEntries(outputChannel);
        assert.equal(catalog.status, 'ready');
        assert.deepEqual(
            catalog.debugEntries.map((entry) => entry.debugConfigurationName),
            ['Whole Stack', 'Earlier Entry', 'Earlier Entry', 'Later Entry'],
        );
        assert.deepEqual(catalog.duplicateDebugEntryNames, ['Earlier Entry']);

        const visibleDocument = extension.__test.getVisibleDebugConfigurationDocument(' Earlier Entry ');
        assert.equal(visibleDocument.name, 'Earlier Entry');
        assert.equal(
            extension.__test.getVisibleDebugConfigurationDocument('Hidden Entry'),
            undefined,
        );
        assert.equal(
            extension.__test.getVisibleDebugConfigurationDocument('Missing Entry'),
            undefined,
        );

        // Companion VSIX resolution: `vsce package` writes the plain
        // <name>-<version>.vsix name next to the extension, while a consuming
        // lifecycle may copy a publisher-prefixed name into .devcontainer/dist.
        // Both must be found, with the dist copy taking precedence.
        assert.equal(typeof extension.__test.getHostControlExtensionSourceMetadata, 'function');

        const companionFixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-container-workspace-control-companion-'));

        try {
            const consumingWorkspacePath = path.join(companionFixtureRoot, 'consuming');
            const siblingExtensionPath = path.join(companionFixtureRoot, 'vscode-extensions', 'extensions', 'dev-container-host-control');
            fs.mkdirSync(consumingWorkspacePath, { recursive: true });
            fs.mkdirSync(siblingExtensionPath, { recursive: true });
            fs.writeFileSync(path.join(siblingExtensionPath, 'package.json'), JSON.stringify({ version: '9.9.9' }));
            const plainVsixPath = path.join(siblingExtensionPath, 'dev-container-host-control-9.9.9.vsix');
            fs.writeFileSync(plainVsixPath, 'fake vsix');

            vscodeMock.workspace.workspaceFolders = [
                { name: 'Consuming', index: 0, uri: { fsPath: consumingWorkspacePath } },
            ];

            const siblingMetadata = await extension.__test.getHostControlExtensionSourceMetadata(outputChannel);
            assert.equal(siblingMetadata.version, '9.9.9');
            assert.equal(siblingMetadata.vsixExists, true);
            assert.equal(siblingMetadata.vsixPath, plainVsixPath);

            const distDirectoryPath = path.join(consumingWorkspacePath, '.devcontainer', 'dist');
            fs.mkdirSync(distDirectoryPath, { recursive: true });
            const prefixedDistVsixPath = path.join(distDirectoryPath, 'karolis-mauragas.dev-container-host-control-9.9.9.vsix');
            fs.writeFileSync(prefixedDistVsixPath, 'fake vsix');

            const distMetadata = await extension.__test.getHostControlExtensionSourceMetadata(outputChannel);
            assert.equal(distMetadata.vsixExists, true);
            assert.equal(distMetadata.vsixPath, prefixedDistVsixPath);
        } finally {
            fs.rmSync(companionFixtureRoot, { recursive: true, force: true });
        }
    } finally {
        vscodeMock.workspace.workspaceFolders = previousWorkspaceFolders;
        vscodeMock.workspace.getConfiguration = previousGetConfiguration;
    }
});

test('activate registers commands, tools and task providers, and disposal clears timers', async () => {
    const previousWorkspaceFolders = vscodeMock.workspace.workspaceFolders;
    const previousIsTrusted = vscodeMock.workspace.isTrusted;
    const temporaryWorkspacePath = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-vscode-control-activate-'));
    const context = { subscriptions: [] };

    try {
        vscodeMock.__test.resetTestState();
        vscodeMock.workspace.isTrusted = true;
        vscodeMock.workspace.workspaceFolders = [
            { name: 'Workspace', index: 0, uri: { fsPath: temporaryWorkspacePath, scheme: 'file' } },
        ];

        extension.activate(context);

        assert.deepEqual(
            vscodeMock.__test.registeredCommands.map((registration) => registration.command).sort(),
            [
                'workspaceControl.captureAndroidAppLogs',
                'workspaceControl.installBuiltAndroidApp',
                'workspaceControl.openExistingFullStack',
                'workspaceControl.startFullStack',
                'workspaceControl.startFullStackReusingBrowserTabs',
                'workspaceControl.startFullStackWithAndroid',
                'workspaceControl.startNamedDebugEntry',
            ],
        );
        assert.deepEqual(
            vscodeMock.__test.registeredTools.map((registration) => registration.name).sort(),
            [
                'get_workspace_debug_entries',
                'get_workspace_full_stack_status',
                'open_workspace_full_stack_browser_tabs',
                'start_workspace_full_stack',
                'start_workspace_full_stack_reusing_browser_tabs',
                'start_workspace_named_debug_entry',
            ],
        );
        assert.deepEqual(
            vscodeMock.__test.registeredTaskProviders.map((registration) => registration.type),
            ['workspace-android', 'workspace-browser'],
        );
        assert.ok(context.subscriptions.length > 0);
        assert.ok(vscodeMock.__test.outputLines.some((line) => line.includes('No MCP servers configured')));

        // A registered command is invocable through the captured callback;
        // with no workspace folder it reports a structured failure.
        const startNamedRegistration = vscodeMock.__test.registeredCommands
            .find((registration) => registration.command === 'workspaceControl.startNamedDebugEntry');
        vscodeMock.workspace.workspaceFolders = [];
        const unavailableResult = await startNamedRegistration.callback(undefined);
        assert.equal(unavailableResult.failureReason, 'debug-entry-catalog-unavailable');

        for (const subscription of context.subscriptions) {
            subscription.dispose?.();
        }

        // Disposal cleared the debounced browser-tab snapshot timer.
        await new Promise((resolve) => setTimeout(resolve, 300));
        assert.equal(
            fs.existsSync(path.join(temporaryWorkspacePath, '.vscode', '.runtime-state', 'browser-tabs.json')),
            false,
        );
    } finally {
        for (const subscription of context.subscriptions) {
            subscription.dispose?.();
        }

        vscodeMock.workspace.workspaceFolders = previousWorkspaceFolders;
        vscodeMock.workspace.isTrusted = previousIsTrusted;
        fs.rmSync(temporaryWorkspacePath, { recursive: true, force: true });
    }
});

});
