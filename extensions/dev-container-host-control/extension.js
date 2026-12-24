'use strict';

const childProcess = require('node:child_process');
const fileSystemSync = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');

// ── Command identifiers ────────────────────────────────────────────────────

const detectDevicesCommandId = 'devContainerHostControl.detectDevices';
const listEmulatorsCommandId = 'devContainerHostControl.listEmulators';
const startEmulatorCommandId = 'devContainerHostControl.startEmulator';
const startEmulatorIfNeededCommandId = 'devContainerHostControl.startEmulatorIfNeeded';
const installBuiltAndroidAppCommandId = 'devContainerHostControl.installBuiltAndroidApp';
const captureAndroidAppLogsCommandId = 'devContainerHostControl.captureAndroidAppLogs';
const createEmulatorCommandId = 'devContainerHostControl.createEmulator';
const refreshAndroidStatusCommandId = 'devContainerHostControl.refreshAndroidStatus';
const openDevContainerWorkspaceCommandId = 'devContainerHostControl.openDevContainerWorkspace';
const openDevContainerWorktreeCommandId = 'devContainerHostControl.openDevContainerWorktree';

// ── Language model tool names ──────────────────────────────────────────────

const getAndroidDevicesToolName = 'get_android_devices';
const listAndroidAvdEmulatorsToolName = 'list_android_avd_emulators';
const startAndroidEmulatorToolName = 'start_android_emulator';
const createAndroidEmulatorToolName = 'create_android_emulator';

// ── Settings ───────────────────────────────────────────────────────────────

const androidSdkPathSettingName = 'devContainerHostControl.androidSdkPath';
const adbPathSettingName = 'devContainerHostControl.adbPath';
const adbExposeToLocalNetworkSettingName = 'devContainerHostControl.adb.exposeToLocalNetwork';

// androidSdkPath/adbPath name executables that run on the host, so they are
// machine-scoped in package.json (user settings only) and must never be
// taken from workspace/folder settings. This helper also guards against
// non-string values, which would otherwise crash activation on .trim().
function getConfiguredStringSetting(settingName, outputChannel) {
    const configuredValue = vscode.workspace.getConfiguration().get(settingName, '');

    if (typeof configuredValue !== 'string') {
        outputChannel?.appendLine(`Ignoring non-string value for ${settingName}; using the default.`);
        return '';
    }

    return configuredValue.trim();
}

function shouldExposeAdbServerToLocalNetwork() {
    // Only an explicit false disables the '-a' (all-interfaces) adb bind;
    // anything else keeps the dev-container-reachable default.
    return vscode.workspace.getConfiguration().get(adbExposeToLocalNetworkSettingName, true) !== false;
}

function assertTrustedWorkspaceForWorkspaceWork(operation) {
    if (!vscode.workspace.isTrusted) {
        throw new Error(`Trust the workspace before ${operation} with Dev Container Host Control.`);
    }
}

// AVD names are passed as a spawn argument array (never a shell), so the
// security-relevant rule is rejecting leading-dash flag injection and path
// separators, while still allowing the spaces/underscores avdmanager names
// legitimately contain.
const avdNamePattern = /^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,127}$/;

function isValidAvdName(value) {
    return typeof value === 'string' && avdNamePattern.test(value.trim())
        && !value.trim().includes('/')
        && !value.trim().includes('\\');
}

function isValidSystemImage(value) {
    return typeof value === 'string'
        && /^system-images;[A-Za-z0-9._+-]+;[A-Za-z0-9._+-]+;[A-Za-z0-9._+-]+$/.test(value.trim());
}

function isValidBaseReference(value) {
    if (typeof value !== 'string') {
        return false;
    }

    const trimmedValue = value.trim();
    // Allow ordinary refs plus commit-ish suffixes (HEAD~1, HEAD^2,
    // HEAD@{1}); still reject flag injection (leading '-'), ranges ('..'),
    // whitespace/control characters, and ref-format metacharacters. The
    // value is only ever passed as a spawn argument, never through a shell.
    return trimmedValue.length > 0
        && !trimmedValue.startsWith('-')
        && !trimmedValue.includes('..')
        && !trimmedValue.startsWith('/')
        && !trimmedValue.endsWith('/')
        && !trimmedValue.endsWith('.lock')
        && !/[\s:?*[\]\\]/.test(trimmedValue)
        && !/[\u0000-\u001f\u007f]/.test(trimmedValue)
        && /^(?:[A-Za-z0-9][A-Za-z0-9._/-]*)?(?:[~^]\d*|@\{\d+\})*$/.test(trimmedValue)
        && trimmedValue !== '@';
}

// ── Timing ─────────────────────────────────────────────────────────────────

const deviceRefreshIntervalMilliseconds = 10_000;
const deviceDetectionAttemptCount = 4;
const deviceDetectionPollIntervalMilliseconds = 1_000;
const emulatorStartupPollIntervalMilliseconds = 3_000;
const emulatorStartupTimeoutMilliseconds = 90_000;
const adbServerPortForDevContainer = 5037;
const hostedApiReversePort = 5258;
const apkInstallTimeoutMilliseconds = 120_000;
const appLaunchTimeoutMilliseconds = 30_000;
const logcatCaptureTimeoutMilliseconds = 30_000;
const logcatCaptureMaxBufferBytes = 16 * 1024 * 1024;
const developmentContainerStartupTimeoutMilliseconds = 20 * 60 * 1000;
const developmentContainerStartupMaxBufferBytes = 32 * 1024 * 1024;
const gitMetadataCommandTimeoutMilliseconds = 15_000;
const gitWorktreeCommandTimeoutMilliseconds = 120_000;

// ── Dev-container worktree constants ──────────────────────────────────────

const gitCommandPath = 'git';
const developmentContainerCommandPath = 'devcontainer';
const defaultWorktreeBaseReferenceCandidates = new Set(['origin/main', 'main', 'origin/master', 'master']);
const createNewBranchLabel = '$(git-branch-create) Create a new branch';
const enterBaseReferenceManuallyLabel = '$(pencil) Enter base ref manually...';
const devContainerCheckoutMarkerRelativePaths = [
    ['.devcontainer', 'devcontainer.json'],
];

// ── Workspace runtime-state paths ───────────────────────────────────────────

const androidBuildRuntimeStateRelativePathSegments = ['.vscode', '.runtime-state', 'android-build.json'];
const androidLogcatRuntimeStateRelativePathSegments = ['.vscode', '.runtime-state', 'android-logcat.txt'];

// ── Common Android SDK paths by platform ───────────────────────────────────

const commonAndroidSdkPaths = {
    darwin: [
        path.join(os.homedir(), 'Library', 'Android', 'sdk'),
    ],
    linux: [
        path.join(os.homedir(), 'Android', 'Sdk'),
        '/usr/local/lib/android/sdk',
    ],
    win32: [
        path.join(os.homedir(), 'AppData', 'Local', 'Android', 'Sdk'),
    ],
};

// ── SDK / binary discovery ─────────────────────────────────────────────────

function discoverAndroidSdkRoot(outputChannel) {
    const configuredPath = getConfiguredStringSetting(androidSdkPathSettingName, outputChannel);

    if (configuredPath.length > 0) {
        outputChannel.appendLine(`Using configured Android SDK path: ${configuredPath}`);
        return configuredPath;
    }

    const fromEnvironment = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;

    if (fromEnvironment && fromEnvironment.trim().length > 0) {
        outputChannel.appendLine(`Discovered Android SDK path from environment variable: ${fromEnvironment}`);
        return fromEnvironment.trim();
    }

    const platformCandidates = commonAndroidSdkPaths[process.platform] ?? [];

    for (const candidate of platformCandidates) {
        try {
            fileSystemSync.accessSync(candidate);
            outputChannel.appendLine(`Discovered Android SDK path from common location: ${candidate}`);
            return candidate;
        } catch {
            // Continue searching.
        }
    }

    outputChannel.appendLine('Could not discover the Android SDK root. Configure devContainerHostControl.androidSdkPath or set the ANDROID_HOME environment variable.');
    return undefined;
}

function discoverAdbPath(sdkRoot, outputChannel) {
    const configuredPath = getConfiguredStringSetting(adbPathSettingName, outputChannel);

    if (configuredPath.length > 0) {
        outputChannel.appendLine(`Using configured adb path: ${configuredPath}`);
        return configuredPath;
    }

    if (sdkRoot) {
        const sdkAdbPath = path.join(sdkRoot, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');

        try {
            fileSystemSync.accessSync(sdkAdbPath);
            outputChannel.appendLine(`Discovered adb at: ${sdkAdbPath}`);
            return sdkAdbPath;
        } catch {
            // Fall through to PATH discovery.
        }
    }

    outputChannel.appendLine('adb not found in SDK platform-tools; relying on system PATH.');
    return 'adb';
}

function discoverAvdManagerPath(sdkRoot, outputChannel) {
    if (!sdkRoot) {
        return undefined;
    }

    const candidates = [
        path.join(sdkRoot, 'cmdline-tools', 'latest', 'bin', process.platform === 'win32' ? 'avdmanager.bat' : 'avdmanager'),
        path.join(sdkRoot, 'cmdline-tools', 'bin', process.platform === 'win32' ? 'avdmanager.bat' : 'avdmanager'),
        path.join(sdkRoot, 'tools', 'bin', process.platform === 'win32' ? 'avdmanager.bat' : 'avdmanager'),
    ];

    for (const candidate of candidates) {
        try {
            fileSystemSync.accessSync(candidate);
            outputChannel.appendLine(`Discovered avdmanager at: ${candidate}`);
            return candidate;
        } catch {
            // Continue searching.
        }
    }

    outputChannel.appendLine('avdmanager not found in common cmdline-tools locations.');
    return undefined;
}

function discoverEmulatorPath(sdkRoot, outputChannel) {
    if (!sdkRoot) {
        return undefined;
    }

    const emulatorBinary = path.join(sdkRoot, 'emulator', process.platform === 'win32' ? 'emulator.exe' : 'emulator');

    try {
        fileSystemSync.accessSync(emulatorBinary);
        outputChannel.appendLine(`Discovered emulator at: ${emulatorBinary}`);
        return emulatorBinary;
    } catch {
        outputChannel.appendLine('emulator binary not found in SDK emulator directory.');
        return undefined;
    }
}

// ── Process execution helpers ──────────────────────────────────────────────

const escapedDoubleQuoteForLogging = String.raw`\"`;

function formatCommandValueForLogging(value) {
    if (/[\s"]/u.test(value)) {
        return `"${value.replaceAll('"', escapedDoubleQuoteForLogging)}"`;
    }

    return value;
}

function formatCommandForLogging(commandPath, commandArguments = []) {
    return [commandPath, ...commandArguments]
        .map((value) => formatCommandValueForLogging(String(value)))
        .join(' ');
}

function isWindowsCommandScriptPath(commandPath) {
    return process.platform === 'win32'
        && typeof commandPath === 'string'
        && (commandPath.toLowerCase().endsWith('.bat') || commandPath.toLowerCase().endsWith('.cmd'));
}

function quoteValueForWindowsCommandInterpreter(value) {
    return `"${String(value).replaceAll('"', '""').replaceAll('%', '%%')}"`;
}

function normalizeCommandForExecution(commandPath, commandArguments = []) {
    const normalizedCommandArguments = Array.isArray(commandArguments)
        ? commandArguments.map(String)
        : [];

    if (!isWindowsCommandScriptPath(commandPath)) {
        return {
            executablePath: commandPath,
            executableArguments: normalizedCommandArguments,
        };
    }

    const windowsCommandInterpreterPath = process.env.ComSpec && process.env.ComSpec.trim().length > 0
        ? process.env.ComSpec.trim()
        : 'cmd.exe';
    const windowsCommandLine = [commandPath, ...normalizedCommandArguments]
        .map((value) => quoteValueForWindowsCommandInterpreter(value))
        .join(' ');

    return {
        executablePath: windowsCommandInterpreterPath,
        executableArguments: ['/d', '/s', '/c', windowsCommandLine],
    };
}

function killChildProcessTreeLocal(child) {
    if (!child?.pid) {
        return Promise.resolve();
    }

    if (process.platform === 'win32') {
        return new Promise((resolve) => {
            childProcess.execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => resolve());
        });
    }

    try {
        process.kill(-child.pid, 'SIGKILL');
    } catch {
        // The process group already exited; nothing to clean up.
    }

    return Promise.resolve();
}

// Spawn-based (not execFile) so timeouts/output-cap overflow can kill the
// whole process tree — e.g. a .bat shim's java child — instead of only the
// direct child. Arguments are always passed as an array (never a shell),
// including through the Windows cmd.exe normalization above.
function execCommand(
    commandPath,
    commandArguments,
    outputChannel,
    timeoutMilliseconds = 15_000,
    maxBufferBytes = 1024 * 1024,
    executionOptions = {},
) {
    return new Promise((resolve, reject) => {
        const normalizedCommand = normalizeCommandForExecution(commandPath, commandArguments);
        const formattedCommand = formatCommandForLogging(commandPath, commandArguments);

        if (executionOptions.quiet !== true) {
            outputChannel.appendLine(`Running: ${formattedCommand}`);
        }

        let standardOutput = '';
        let standardError = '';
        let timedOut = false;
        let maximumOutputExceeded = false;
        let spawnFailure = null;
        let childHasExited = false;

        const child = childProcess.spawn(
            normalizedCommand.executablePath,
            normalizedCommand.executableArguments,
            {
                cwd: executionOptions.cwd,
                windowsHide: true,
                detached: process.platform !== 'win32',
                stdio: ['ignore', 'pipe', 'pipe'],
            },
        );

        let outputByteLength = 0;

        const appendOutput = (isStandardError, chunk) => {
            if (maximumOutputExceeded) {
                return;
            }

            if (isStandardError) {
                standardError += chunk;
            } else {
                standardOutput += chunk;
            }

            // Count bytes, not UTF-16 code units, so multi-byte output
            // cannot slip past the cap.
            outputByteLength += Buffer.byteLength(chunk, 'utf8');

            if (outputByteLength > maxBufferBytes) {
                maximumOutputExceeded = true;
                if (!childHasExited) {
                    void killChildProcessTreeLocal(child);
                }
            }
        };

        child.stdout?.setEncoding('utf8');
        child.stderr?.setEncoding('utf8');
        child.stdout?.on('data', (chunk) => appendOutput(false, chunk));
        child.stderr?.on('data', (chunk) => appendOutput(true, chunk));
        child.on('error', (error) => {
            spawnFailure = error;
        });

        const timeoutTimer = setTimeout(() => {
            timedOut = true;
            if (!childHasExited) {
                void killChildProcessTreeLocal(child);
            }
        }, timeoutMilliseconds);

        child.on('close', async (exitCode, signal) => {
            childHasExited = true;
            clearTimeout(timeoutTimer);

            if (executionOptions.quiet !== true && standardError.trim().length > 0) {
                outputChannel.appendLine(`stderr: ${standardError.trim()}`);
            }

            if (exitCode === 0 && !signal && !spawnFailure && !maximumOutputExceeded) {
                resolve(standardOutput ?? '');
                return;
            }

            if (child.pid && exitCode === null) {
                await killChildProcessTreeLocal(child);
            }

            let reason = spawnFailure?.message ?? null;
            if (reason === null) {
                if (maximumOutputExceeded) {
                    reason = `stdout/stderr exceeded the maximum output length of ${maxBufferBytes} bytes`;
                } else if (signal) {
                    reason = `terminated by signal ${signal}`;
                } else {
                    reason = `exited with code ${exitCode}`;
                }
            }
            const timedOutNote = timedOut ? ` (timed out after ${timeoutMilliseconds} ms)` : '';
            reject(new Error(`Command '${formattedCommand}' failed${timedOutNote}: ${reason}`));
        });
    });
}

let adbAllInterfacesWarningHasBeenShown = false;

async function ensureAdbServerIsReachableFromDevContainer(adbPath, outputChannel) {
    try {
        await execCommand(adbPath, ['kill-server'], outputChannel);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine(`Ignoring adb kill-server failure while reconfiguring host adb: ${message}`);
    }

    if (!shouldExposeAdbServerToLocalNetwork()) {
        outputChannel.appendLine(`Starting adb server bound to localhost only (${adbExposeToLocalNetworkSettingName} is false); a dev container on another host may not be able to reach port ${adbServerPortForDevContainer}.`);
        await execCommand(adbPath, ['start-server'], outputChannel);
        return;
    }

    // SECURITY: `adb -a` binds the adb server to all interfaces so a dev
    // container can reach it, which also exposes adb (shell/install) to
    // every device on the local network. Warn once per activation.
    outputChannel.appendLine(`Restarting adb server with '-a' so dev containers can reach port ${adbServerPortForDevContainer}. WARNING: this exposes the host adb server to the local network; set ${adbExposeToLocalNetworkSettingName} to false to bind localhost only.`);

    if (!adbAllInterfacesWarningHasBeenShown) {
        adbAllInterfacesWarningHasBeenShown = true;
        void vscode.window.showWarningMessage(`Dev Container Host Control restarted the host adb server with '-a', exposing adb on port ${adbServerPortForDevContainer} to the local network so a dev container can reach it. Set ${adbExposeToLocalNetworkSettingName} to false in user settings to bind localhost only.`);
    }

    await execCommand(adbPath, ['-a', 'start-server'], outputChannel);
}

// ── Device and AVD parsing ─────────────────────────────────────────────────

function parseAdbDevices(adbOutput) {
    const devices = [];

    for (const line of adbOutput.split('\n')) {
        const trimmedLine = line.trim();

        if (trimmedLine.length === 0 || trimmedLine.startsWith('List of devices')) {
            continue;
        }

        const parts = trimmedLine.split(/\s+/);

        if (parts.length < 2) {
            continue;
        }

        const serialNumber = parts[0];
        const state = parts[1];

        // Extract model from -l extended fields, e.g. "model:Pixel_6"
        const modelToken = parts.find((part) => part.startsWith('model:'));
        const productModel = modelToken ? modelToken.slice('model:'.length).replaceAll('_', ' ') : undefined;

        const transportToken = parts.find((part) => part.startsWith('transport_id:'));
        const transport = transportToken ? transportToken.slice('transport_id:'.length) : undefined;

        devices.push({ serialNumber, state, transport, productModel });
    }

    return devices;
}

function parseAvdList(avdManagerOutput) {
    const avds = [];
    const namePattern = /Name:\s+(.+)/;
    const targetPattern = /Target:\s+(.+)/;
    const apiPattern = /API level:\s+(\d+)/;

    let currentAvd;

    for (const line of avdManagerOutput.split('\n')) {
        const trimmedLine = line.trim();

        const nameMatch = namePattern.exec(trimmedLine);
        if (nameMatch) {
            if (currentAvd) {
                avds.push(currentAvd);
            }

            currentAvd = { name: nameMatch[1].trim(), target: undefined, apiLevel: undefined };
            continue;
        }

        const targetMatch = targetPattern.exec(trimmedLine);
        if (targetMatch && currentAvd) {
            currentAvd.target = targetMatch[1].trim();
            continue;
        }

        const apiMatch = apiPattern.exec(trimmedLine);
        if (apiMatch && currentAvd) {
            currentAvd.apiLevel = Number.parseInt(apiMatch[1], 10);
        }
    }

    if (currentAvd) {
        avds.push(currentAvd);
    }

    return avds;
}

function parseEmulatorListAvds(emulatorListOutput) {
    return emulatorListOutput
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((name) => ({ name, target: undefined, apiLevel: undefined }));
}

// ── Workspace file helpers ─────────────────────────────────────────────────

function getPrimaryWorkspaceFolder() {
    const [workspaceFolder] = vscode.workspace.workspaceFolders ?? [];
    return workspaceFolder;
}

function normalizeWorkspaceRelativePathSegments(relativePath) {
    if (typeof relativePath !== 'string') {
        return undefined;
    }

    const normalizedRelativePath = relativePath.trim().replaceAll('\\', '/');

    if (normalizedRelativePath.length === 0) {
        return undefined;
    }

    const pathSegments = normalizedRelativePath
        .split('/')
        .map((pathSegment) => pathSegment.trim())
        .filter((pathSegment) => pathSegment.length > 0);

    if (pathSegments.length === 0 || pathSegments.some((pathSegment) => pathSegment === '.' || pathSegment === '..')) {
        return undefined;
    }

    return pathSegments;
}

function getWorkspaceUriFromRelativePath(relativePath) {
    const workspaceFolder = getPrimaryWorkspaceFolder();

    if (!workspaceFolder) {
        return undefined;
    }

    const pathSegments = normalizeWorkspaceRelativePathSegments(relativePath);

    if (!pathSegments) {
        return undefined;
    }

    return vscode.Uri.joinPath(workspaceFolder.uri, ...pathSegments);
}

async function readWorkspaceJsonDocument(relativePathSegments, outputChannel) {
    const workspaceFolder = getPrimaryWorkspaceFolder();

    if (!workspaceFolder) {
        throw new Error('No workspace folder is open, so Android build metadata cannot be read.');
    }

    const documentUri = vscode.Uri.joinPath(workspaceFolder.uri, ...relativePathSegments);
    outputChannel.appendLine(`Reading workspace JSON document from ${documentUri.toString(true)}`);

    const documentContents = await vscode.workspace.fs.readFile(documentUri);
    return JSON.parse(Buffer.from(documentContents).toString('utf8'));
}

function sanitizeTemporaryFileNameSegment(value) {
    return value.replace(/[^a-zA-Z0-9._-]+/g, '-');
}

function isPhysicalDevice(device) {
    return typeof device?.serialNumber === 'string' && !device.serialNumber.startsWith('emulator-');
}

function findReadyDevice(devices) {
    // Delegate to the install-target ordering so the first-listed ready
    // emulator cannot mask a ready physical phone: callers log/skip based
    // on this result and must name the device they actually acted on.
    return choosePreferredInstallTarget(devices);
}

function choosePreferredInstallTarget(devices) {
    const connectedDevices = devices.filter((device) => device.state === 'device');
    const connectedPhysicalDevice = connectedDevices.find(isPhysicalDevice);
    const connectedEmulator = connectedDevices.find((device) => typeof device?.serialNumber === 'string' && device.serialNumber.startsWith('emulator-'));

    // Prefer a connected physical phone so the Full Stack + Android launch
    // installs on the device the developer plugged in instead of silently
    // choosing a running emulator.
    return connectedPhysicalDevice ?? connectedEmulator ?? connectedDevices[0];
}

function collectConnectedEmulatorSerialNumbers(devices) {
    return new Set(
        devices
            .filter((device) => device.serialNumber.startsWith('emulator-'))
            .map((device) => device.serialNumber),
    );
}

async function getConnectedEmulatorSerialNumbers(adbPath, outputChannel) {
    const devicesResult = await getConnectedDevices(adbPath, outputChannel);
    return collectConnectedEmulatorSerialNumbers(devicesResult.devices);
}

async function readAndroidBuildMetadata(outputChannel) {
    const runtimeStateDocument = await readWorkspaceJsonDocument(androidBuildRuntimeStateRelativePathSegments, outputChannel);
    const applicationId = typeof runtimeStateDocument?.applicationId === 'string'
        ? runtimeStateDocument.applicationId.trim()
        : '';
    const apkRelativePath = typeof runtimeStateDocument?.apkRelativePath === 'string'
        ? runtimeStateDocument.apkRelativePath.trim()
        : '';

    if (!/^[A-Za-z0-9._]+$/.test(applicationId)) {
        throw new Error(`Android build metadata does not contain a valid applicationId. Found: '${applicationId || '(empty)'}'.`);
    }

    if (!apkRelativePath.endsWith('.apk')) {
        throw new Error(`Android build metadata does not contain a valid apkRelativePath. Found: '${apkRelativePath || '(empty)'}'.`);
    }

    return {
        applicationId,
        apkRelativePath,
    };
}

function filterAndroidLogcatOutput(logcatOutput, applicationId) {
    const interestingTokens = [
        applicationId,
        'AndroidRuntime',
        'FATAL EXCEPTION',
        'ActivityManager',
        'Force finishing activity',
        'am_crash',
        'Mono',
        '.NET',
    ];

    return logcatOutput
        .split('\n')
        .filter((logLine) => interestingTokens.some((interestingToken) => logLine.includes(interestingToken)));
}

async function writeWorkspaceTextDocument(relativePathSegments, documentContents, outputChannel) {
    const workspaceFolder = getPrimaryWorkspaceFolder();

    if (!workspaceFolder) {
        throw new Error('No workspace folder is open, so the Android log snapshot cannot be written.');
    }

    const documentUri = vscode.Uri.joinPath(workspaceFolder.uri, ...relativePathSegments);
    await vscode.workspace.fs.writeFile(documentUri, Buffer.from(documentContents, 'utf8'));
    outputChannel.appendLine(`Wrote workspace document to ${documentUri.toString(true)}`);

    const textDocument = await vscode.workspace.openTextDocument(documentUri);
    await vscode.window.showTextDocument(textDocument, { preview: false });

    return documentUri;
}

// ── Dev-container worktree helpers ────────────────────────────────────────

function stripLocalBranchReferencePrefix(branchReference) {
    const localBranchPrefix = 'refs/heads/';

    return branchReference.startsWith(localBranchPrefix)
        ? branchReference.slice(localBranchPrefix.length)
        : branchReference;
}

function parseWorktreeListPorcelainZero(worktreeListOutput) {
    const worktreeRecords = [];
    let currentRecord = {};

    const pushCurrentRecord = () => {
        if (typeof currentRecord.path === 'string' && currentRecord.path.length > 0) {
            worktreeRecords.push(currentRecord);
        }

        currentRecord = {};
    };

    for (const field of worktreeListOutput.split('\0')) {
        if (field.length === 0) {
            pushCurrentRecord();
            continue;
        }

        const separatorIndex = field.indexOf(' ');
        const fieldName = separatorIndex >= 0 ? field.slice(0, separatorIndex) : field;
        const fieldValue = separatorIndex >= 0 ? field.slice(separatorIndex + 1) : '';

        switch (fieldName) {
            case 'worktree':
                if (typeof currentRecord.path === 'string') {
                    pushCurrentRecord();
                }

                currentRecord.path = fieldValue;
                break;
            case 'HEAD':
                currentRecord.head = fieldValue;
                break;
            case 'branch':
                currentRecord.branchReference = fieldValue;
                currentRecord.branchName = stripLocalBranchReferencePrefix(fieldValue);
                break;
            case 'bare':
                currentRecord.isBare = true;
                break;
            case 'detached':
                currentRecord.isDetached = true;
                break;
            case 'locked':
                currentRecord.isLocked = true;
                break;
            case 'prunable':
                currentRecord.isPrunable = true;
                currentRecord.pruneReason = fieldValue || undefined;
                break;
            default:
                currentRecord[fieldName] = fieldValue || true;
                break;
        }
    }

    pushCurrentRecord();
    return worktreeRecords;
}

function trimHyphenPadding(value) {
    let startIndex = 0;
    let endIndex = value.length;

    while (startIndex < endIndex && value[startIndex] === '-') {
        startIndex += 1;
    }

    while (endIndex > startIndex && value[endIndex - 1] === '-') {
        endIndex -= 1;
    }

    return value.slice(startIndex, endIndex);
}

function sanitizeBranchNameForPathSegment(branchName) {
    const normalizedBranchName = branchName
        .trim()
        .replace(/^refs\/heads\//u, '')
        .replace(/^refs\/remotes\//u, '');

    const collapsedBranchName = normalizedBranchName
        .replace(/[^A-Za-z0-9._-]+/gu, '-');
    const sanitizedBranchName = trimHyphenPadding(collapsedBranchName)
        .slice(0, 96);

    const trimmedSanitizedBranchName = trimHyphenPadding(sanitizedBranchName);
    return trimmedSanitizedBranchName.length > 0 ? trimmedSanitizedBranchName : 'worktree';
}

function getDefaultWorktreePath(repositoryRootPath, branchName) {
    const repositoryParentPath = path.dirname(repositoryRootPath);
    const repositoryFolderName = path.basename(repositoryRootPath);
    const worktreeParentPath = path.join(repositoryParentPath, `${repositoryFolderName}-worktrees`);

    return path.join(worktreeParentPath, sanitizeBranchNameForPathSegment(branchName));
}

function pathIsInsideDirectory(candidatePath, directoryPath) {
    const resolvedCandidatePath = path.resolve(candidatePath);
    const resolvedDirectoryPath = path.resolve(directoryPath);
    const relativePath = path.relative(resolvedDirectoryPath, resolvedCandidatePath);

    return relativePath.length > 0
        && relativePath !== '..'
        && !relativePath.startsWith(`..${path.sep}`)
        && !path.isAbsolute(relativePath);
}

function resolveTargetWorktreePathInput(candidatePathInput, repositoryRootPath, homeDirectoryPath = os.homedir()) {
    const trimmedCandidatePath = candidatePathInput.trim();

    if (trimmedCandidatePath === '~') {
        return path.resolve(homeDirectoryPath);
    }

    if (trimmedCandidatePath.startsWith('~/') || trimmedCandidatePath.startsWith('~\\')) {
        return path.resolve(path.join(homeDirectoryPath, trimmedCandidatePath.slice(2)));
    }

    if (path.isAbsolute(trimmedCandidatePath)) {
        return path.resolve(trimmedCandidatePath);
    }

    return path.resolve(path.dirname(repositoryRootPath), trimmedCandidatePath);
}

function requireDevContainerCheckout(repositoryRootPath, options = {}) {
    const pathExistsSync = options.pathExistsSync ?? fileSystemSync.existsSync;
    const missingMarkerPaths = devContainerCheckoutMarkerRelativePaths
        .map((relativePathSegments) => path.join(repositoryRootPath, ...relativePathSegments))
        .filter((markerPath) => !pathExistsSync(markerPath));

    if (missingMarkerPaths.length > 0) {
        throw new Error('Open a local checkout with a .devcontainer/devcontainer.json configuration before starting the dev-container worktree picker.');
    }
}

function hasDevelopmentContainerConfigSync(worktreePath) {
    return fileSystemSync.existsSync(path.join(worktreePath, '.devcontainer', 'devcontainer.json'));
}

function getWorktreeBranchDescription(worktreeRecord) {
    if (worktreeRecord.branchName) {
        return worktreeRecord.branchName;
    }

    return worktreeRecord.isDetached ? 'detached HEAD' : 'no branch';
}

function getSelectableWorktreeItems(repositoryRootPath, worktreeRecords, options = {}) {
    const resolvedRepositoryRootPath = path.resolve(repositoryRootPath);
    const includeCurrentCheckout = options.includeCurrentCheckout ?? true;
    const pathExistsSync = options.pathExistsSync ?? fileSystemSync.existsSync;
    const hasDevelopmentContainerConfig = options.hasDevelopmentContainerConfigSync ?? hasDevelopmentContainerConfigSync;

    return worktreeRecords
        .filter((worktreeRecord) => typeof worktreeRecord.path === 'string' && worktreeRecord.path.length > 0)
        .filter((worktreeRecord) => !worktreeRecord.isBare && !worktreeRecord.isPrunable)
        .filter((worktreeRecord) => {
            const resolvedWorktreePath = path.resolve(worktreeRecord.path);
            return includeCurrentCheckout || resolvedWorktreePath !== resolvedRepositoryRootPath;
        })
        .filter((worktreeRecord) => pathExistsSync(worktreeRecord.path))
        .filter((worktreeRecord) => hasDevelopmentContainerConfig(worktreeRecord.path))
        .map((worktreeRecord) => {
            const resolvedWorktreePath = path.resolve(worktreeRecord.path);
            const isMainWorktree = resolvedWorktreePath === resolvedRepositoryRootPath;
            const branchDescription = getWorktreeBranchDescription(worktreeRecord);

            return {
                label: isMainWorktree ? '$(repo) Main checkout' : `$(git-branch) ${branchDescription}`,
                description: isMainWorktree ? branchDescription : undefined,
                detail: worktreeRecord.path,
                worktreePath: worktreeRecord.path,
            };
        });
}

async function pathExists(candidatePath) {
    try {
        await fs.access(candidatePath);
        return true;
    } catch {
        return false;
    }
}

function requireLocalFileWorkspaceFolder() {
    const workspaceFolder = getPrimaryWorkspaceFolder();

    if (!workspaceFolder) {
        throw new Error('Open a local checkout before starting the dev-container worktree picker.');
    }

    if (workspaceFolder.uri.scheme !== 'file') {
        throw new Error('The dev-container worktree picker must run from a local host checkout, not from an already-open remote dev container.');
    }

    return workspaceFolder;
}

async function getGitRepositoryRootPath(workspaceFolderPath, outputChannel) {
    const repositoryRootPath = (await execCommand(
        gitCommandPath,
        ['rev-parse', '--show-toplevel'],
        outputChannel,
        gitMetadataCommandTimeoutMilliseconds,
        1024 * 1024,
        { cwd: workspaceFolderPath },
    )).trim();

    if (repositoryRootPath.length === 0) {
        throw new Error('Could not resolve the Git repository root for the current workspace.');
    }

    return path.resolve(repositoryRootPath);
}

async function listGitWorktrees(repositoryRootPath, outputChannel) {
    const worktreeListOutput = await execCommand(
        gitCommandPath,
        ['worktree', 'list', '--porcelain', '-z'],
        outputChannel,
        gitMetadataCommandTimeoutMilliseconds,
        4 * 1024 * 1024,
        { cwd: repositoryRootPath },
    );

    return parseWorktreeListPorcelainZero(worktreeListOutput);
}

async function getGitReferenceNames(repositoryRootPath, referencePatterns, outputChannel) {
    const referenceOutput = await execCommand(
        gitCommandPath,
        ['for-each-ref', '--format=%(refname:short)', ...referencePatterns],
        outputChannel,
        gitMetadataCommandTimeoutMilliseconds,
        4 * 1024 * 1024,
        { cwd: repositoryRootPath },
    );

    return [...new Set(
        referenceOutput
            .split('\n')
            .map((referenceName) => referenceName.trim())
            .filter((referenceName) => referenceName.length > 0)
            .filter((referenceName) => !referenceName.endsWith('/HEAD')),
    )];
}

async function getCurrentBranchName(repositoryRootPath, outputChannel) {
    const currentBranchName = (await execCommand(
        gitCommandPath,
        ['branch', '--show-current'],
        outputChannel,
        gitMetadataCommandTimeoutMilliseconds,
        1024 * 1024,
        { cwd: repositoryRootPath },
    )).trim();

    return currentBranchName.length > 0 ? currentBranchName : undefined;
}

async function getBaseReferenceItems(repositoryRootPath, outputChannel) {
    const referenceNames = await getGitReferenceNames(
        repositoryRootPath,
        ['refs/heads', 'refs/remotes'],
        outputChannel,
    );
    const currentBranchName = await getCurrentBranchName(repositoryRootPath, outputChannel);
    const orderedReferenceNames = [];

    for (const baseReferenceCandidate of defaultWorktreeBaseReferenceCandidates) {
        if (referenceNames.includes(baseReferenceCandidate)) {
            orderedReferenceNames.push(baseReferenceCandidate);
        }
    }

    if (currentBranchName && !orderedReferenceNames.includes(currentBranchName)) {
        orderedReferenceNames.push(currentBranchName);
    }

    for (const referenceName of referenceNames) {
        if (!orderedReferenceNames.includes(referenceName)) {
            orderedReferenceNames.push(referenceName);
        }
    }

    return [
        ...orderedReferenceNames.map((referenceName) => ({
            label: referenceName,
            description: defaultWorktreeBaseReferenceCandidates.has(referenceName) ? 'default candidate' : undefined,
        })),
        { label: enterBaseReferenceManuallyLabel, description: 'Use a tag, commit, or other ref' },
    ];
}

async function validateBranchName(repositoryRootPath, branchName, outputChannel) {
    try {
        await execCommand(
            gitCommandPath,
            ['check-ref-format', '--branch', branchName],
            outputChannel,
            gitMetadataCommandTimeoutMilliseconds,
            1024 * 1024,
            { cwd: repositoryRootPath },
        );
        return undefined;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine(`Branch name validation failed: ${message}`);
        return 'Enter a valid Git branch name.';
    }
}

async function promptForTargetWorktreePath(repositoryRootPath, branchName, outputChannel) {
    const defaultTargetPath = getDefaultWorktreePath(repositoryRootPath, branchName);

    const targetPathInput = await vscode.window.showInputBox({
        title: 'Create Dev Container Worktree - Target Path',
        prompt: 'Choose a sibling path for the host-side Git worktree. Relative paths resolve from the repository parent.',
        value: defaultTargetPath,
        validateInput: async (candidatePath) => {
            const trimmedCandidatePath = candidatePath.trim();

            if (trimmedCandidatePath.length === 0) {
                return 'Target path cannot be empty.';
            }

            const resolvedCandidatePath = resolveTargetWorktreePathInput(trimmedCandidatePath, repositoryRootPath);

            if (pathIsInsideDirectory(resolvedCandidatePath, repositoryRootPath)
                || path.resolve(repositoryRootPath) === resolvedCandidatePath) {
                return 'Choose a path outside the repository root.';
            }

            if (await pathExists(resolvedCandidatePath)) {
                return 'Choose a path that does not already exist.';
            }

            outputChannel.appendLine(`Validated worktree target path: ${resolvedCandidatePath}`);
            return undefined;
        },
    });

    return targetPathInput
        ? resolveTargetWorktreePathInput(targetPathInput, repositoryRootPath)
        : undefined;
}

async function promptForNewBranchDetails(repositoryRootPath, outputChannel) {
    const branchName = await vscode.window.showInputBox({
        title: 'Create Dev Container Worktree - Branch',
        prompt: 'Enter the new branch name for the worktree.',
        placeHolder: 'feature/my-change',
        validateInput: async (value) => {
            const trimmedBranchName = value.trim();

            if (trimmedBranchName.length === 0) {
                return 'Branch name cannot be empty.';
            }

            return await validateBranchName(repositoryRootPath, trimmedBranchName, outputChannel);
        },
    });

    if (!branchName) {
        return undefined;
    }

    const baseReferenceSelection = await vscode.window.showQuickPick(
        await getBaseReferenceItems(repositoryRootPath, outputChannel),
        {
            title: 'Create Dev Container Worktree - Base Ref',
            placeHolder: 'Choose the branch, tag, or commit to create the new branch from',
            matchOnDescription: true,
        },
    );

    if (!baseReferenceSelection) {
        return undefined;
    }

    let baseReference = baseReferenceSelection.label;

    if (baseReference === enterBaseReferenceManuallyLabel) {
        const manualBaseReference = await vscode.window.showInputBox({
            title: 'Create Dev Container Worktree - Base Ref',
            prompt: 'Enter the base ref, tag, or commit for the new branch.',
            placeHolder: 'origin/main',
            validateInput: (value) => isValidBaseReference(value) ? undefined : 'Enter a valid base ref (branch, tag, or commit) without spaces or leading dashes.',
        });

        if (!manualBaseReference) {
            return undefined;
        }

        baseReference = manualBaseReference.trim();
    }

    return {
        branchName: branchName.trim(),
        baseReference,
        mode: 'new',
    };
}

async function promptForExistingBranchDetails(repositoryRootPath, worktreeRecords, outputChannel) {
    const checkedOutBranchNames = new Set(
        worktreeRecords
            .map((worktreeRecord) => worktreeRecord.branchName)
            .filter((branchName) => typeof branchName === 'string' && branchName.length > 0),
    );
    const branchNames = await getGitReferenceNames(repositoryRootPath, ['refs/heads'], outputChannel);
    const existingBranchItems = branchNames.map((branchName) => ({
        label: branchName,
        description: checkedOutBranchNames.has(branchName) ? 'already checked out' : 'local branch',
        branchName,
        alreadyCheckedOut: checkedOutBranchNames.has(branchName),
    }));

    if (existingBranchItems.length === 0) {
        void vscode.window.showWarningMessage('No local branches are available for an existing-branch worktree.');
        return undefined;
    }

    const branchSelection = await vscode.window.showQuickPick(existingBranchItems, {
        title: 'Create Dev Container Worktree - Existing Branch',
        placeHolder: 'Choose an existing local branch that is not already checked out',
        matchOnDescription: true,
    });

    if (!branchSelection) {
        return undefined;
    }

    if (branchSelection.alreadyCheckedOut) {
        void vscode.window.showErrorMessage(`Branch '${branchSelection.branchName}' is already checked out in another worktree.`);
        return undefined;
    }

    return {
        branchName: branchSelection.branchName,
        baseReference: undefined,
        mode: 'existing',
    };
}

async function promptForWorktreeBranchDetails(repositoryRootPath, worktreeRecords, outputChannel) {
    const branchModeSelection = await vscode.window.showQuickPick(
        [
            {
                label: createNewBranchLabel,
                description: 'Prompt for branch name and base ref',
                mode: 'new',
            },
            {
                label: '$(git-branch) Use an existing local branch',
                description: 'Branch must not already be checked out',
                mode: 'existing',
            },
        ],
        {
            title: 'Create Dev Container Worktree - Branch Mode',
            placeHolder: 'Choose whether the worktree should create a new branch or use an existing one',
            matchOnDescription: true,
        },
    );

    if (!branchModeSelection) {
        return undefined;
    }

    return branchModeSelection.mode === 'existing'
        ? await promptForExistingBranchDetails(repositoryRootPath, worktreeRecords, outputChannel)
        : await promptForNewBranchDetails(repositoryRootPath, outputChannel);
}

async function createHostWorktree(repositoryRootPath, branchDetails, targetPath, outputChannel) {
    if (typeof branchDetails?.branchName !== 'string' || branchDetails.branchName.trim().startsWith('-')
        || (branchDetails.mode !== 'existing' && !isValidBaseReference(branchDetails.baseReference))) {
        throw new Error('Refusing to create a worktree with an invalid branch name or base reference.');
    }

    const resolvedTargetPath = path.resolve(targetPath);
    const commandArguments = branchDetails.mode === 'existing'
        ? ['worktree', 'add', resolvedTargetPath, branchDetails.branchName]
        : ['worktree', 'add', resolvedTargetPath, '-b', branchDetails.branchName, branchDetails.baseReference];

    await vscode.window.withProgress(
        {
            location: vscode.ProgressLocation.Notification,
            title: `Creating worktree '${branchDetails.branchName}'`,
            cancellable: false,
        },
        async (progress) => {
            progress.report({ message: 'Running host Git worktree add...' });
            await execCommand(
                gitCommandPath,
                commandArguments,
                outputChannel,
                gitWorktreeCommandTimeoutMilliseconds,
                8 * 1024 * 1024,
                { cwd: repositoryRootPath },
            );
        },
    );

    return resolvedTargetPath;
}

async function selectExistingWorktree(repositoryRootPath, worktreeRecords, options = {}) {
    const worktreeItems = getSelectableWorktreeItems(repositoryRootPath, worktreeRecords, options);

    if (worktreeItems.length === 0) {
        void vscode.window.showWarningMessage('No selectable worktrees were found. Run git worktree prune or git worktree repair if stale worktree metadata remains.');
        return undefined;
    }

    const selectedWorktree = await vscode.window.showQuickPick(worktreeItems, {
        title: 'Prepare Dev Container Worktree Folder',
        placeHolder: 'Choose a host-side worktree folder to prepare for the dev-container workflow',
        matchOnDescription: true,
        matchOnDetail: true,
    });

    return selectedWorktree?.worktreePath;
}

async function commandIsAvailable(commandPath, outputChannel) {
    try {
        await execCommand(commandPath, ['--version'], outputChannel, 5_000, 1024 * 1024);
        return true;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine(`Command '${commandPath}' is not available: ${message}`);
        return false;
    }
}

async function startDevContainerIfCliIsAvailable(workspaceFolderPath, outputChannel) {
    if (!await commandIsAvailable(developmentContainerCommandPath, outputChannel)) {
        return {
            attempted: false,
            succeeded: false,
            message: 'The devcontainer CLI is not available on the local host.',
        };
    }

    await vscode.window.withProgress(
        {
            location: vscode.ProgressLocation.Notification,
            title: 'Building or starting dev container',
            cancellable: false,
        },
        async (progress) => {
            progress.report({ message: 'Running devcontainer up...' });
            await execCommand(
                developmentContainerCommandPath,
                ['up', '--workspace-folder', workspaceFolderPath],
                outputChannel,
                developmentContainerStartupTimeoutMilliseconds,
                developmentContainerStartupMaxBufferBytes,
                { cwd: workspaceFolderPath },
            );
        },
    );

    return {
        attempted: true,
        succeeded: true,
        message: 'devcontainer up completed successfully.',
    };
}

async function openWorkspaceFolder(workspaceFolderPath, outputChannel) {
    outputChannel.appendLine(`Opening workspace folder in a new VS Code window: ${workspaceFolderPath}`);
    await vscode.commands.executeCommand(
        'vscode.openFolder',
        vscode.Uri.file(workspaceFolderPath),
        { forceNewWindow: true },
    );
}

async function openWorkspaceInDevContainerFlow(workspaceFolderPath, outputChannel) {
    const developmentContainerConfigPath = path.join(workspaceFolderPath, '.devcontainer', 'devcontainer.json');

    if (!fileSystemSync.existsSync(developmentContainerConfigPath)) {
        throw new Error(`No checked-in dev-container config was found at ${developmentContainerConfigPath}.`);
    }

    try {
        const startupResult = await startDevContainerIfCliIsAvailable(workspaceFolderPath, outputChannel);

        if (!startupResult.attempted) {
            void vscode.window.showInformationMessage(
                `${startupResult.message} Opening the prepared local folder; use Dev Containers: Reopen in Container or Open Folder in Container from the new window.`,
            );
        } else {
            void vscode.window.showInformationMessage(
                `${startupResult.message} Opening the prepared local folder. If VS Code opens it locally, use Dev Containers: Reopen in Container or Open Folder in Container from the new window.`,
            );
        }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine(`devcontainer up failed: ${message}`);

        const openAnywaySelection = await vscode.window.showWarningMessage(
            `Dev container startup failed: ${message}`,
            'Open Folder Anyway');

        if (openAnywaySelection !== 'Open Folder Anyway') {
            return;
        }
    }

    await openWorkspaceFolder(workspaceFolderPath, outputChannel);
}

function getDevContainerWorkspaceLaneItems(includeCurrentCheckout = true) {
    const worktreeWorkspaceLaneItems = [
        {
            label: '$(add) New worktree',
            description: 'Choose branch details before the dev container starts',
            lane: 'new',
        },
        {
            label: '$(list-tree) Existing worktree',
            description: 'Select a host-side worktree',
            lane: 'existing',
        },
    ];

    if (!includeCurrentCheckout) {
        return worktreeWorkspaceLaneItems;
    }

    return [
        {
            label: '$(folder-opened) Current checkout',
            description: 'Use the already-open repository folder',
            lane: 'current',
        },
        ...worktreeWorkspaceLaneItems,
    ];
}

async function handleOpenDevContainerWorkspace(outputChannel, options = {}) {
    try {
        assertTrustedWorkspaceForWorkspaceWork('creating/selecting dev-container worktrees');
        const workspaceFolder = requireLocalFileWorkspaceFolder();
        const repositoryRootPath = await getGitRepositoryRootPath(workspaceFolder.uri.fsPath, outputChannel);
        requireDevContainerCheckout(repositoryRootPath);
        const worktreeRecords = await listGitWorktrees(repositoryRootPath, outputChannel);
        const includeCurrentCheckout = options.includeCurrentCheckout ?? true;

        const laneSelection = await vscode.window.showQuickPick(
            getDevContainerWorkspaceLaneItems(includeCurrentCheckout),
            {
                title: options.title ?? 'Prepare Dev Container Workspace Folder',
                placeHolder: options.placeHolder ?? 'Choose the workspace lane before the dev container is built or opened',
                matchOnDescription: true,
            },
        );

        if (!laneSelection) {
            return;
        }

        let selectedWorkspacePath;

        if (laneSelection.lane === 'current') {
            selectedWorkspacePath = repositoryRootPath;
        } else if (laneSelection.lane === 'existing') {
            selectedWorkspacePath = await selectExistingWorktree(repositoryRootPath, worktreeRecords, { includeCurrentCheckout });
        } else {
            const branchDetails = await promptForWorktreeBranchDetails(repositoryRootPath, worktreeRecords, outputChannel);

            if (!branchDetails) {
                return;
            }

            const targetWorktreePath = await promptForTargetWorktreePath(repositoryRootPath, branchDetails.branchName, outputChannel);

            if (!targetWorktreePath) {
                return;
            }

            selectedWorkspacePath = await createHostWorktree(
                repositoryRootPath,
                branchDetails,
                targetWorktreePath,
                outputChannel,
            );
        }

        if (!selectedWorkspacePath) {
            return;
        }

        await openWorkspaceInDevContainerFlow(path.resolve(selectedWorkspacePath), outputChannel);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine(`Dev-container worktree picker failed: ${message}`);
        void vscode.window.showErrorMessage(`Dev-container worktree picker failed: ${message}`);
    }
}

// ── Android status data fetching ───────────────────────────────────────────

async function getConnectedDevices(adbPath, outputChannel, options = {}) {
    try {
        const adbOutput = await execCommand(
            adbPath,
            ['devices', '-l'],
            outputChannel,
            15_000,
            1024 * 1024,
            { quiet: options.quiet === true },
        );
        return { success: true, devices: parseAdbDevices(adbOutput) };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        if (options.quiet !== true) {
            outputChannel.appendLine(`Failed to list devices: ${message}`);
        }

        return { success: false, devices: [], error: message };
    }
}

async function getAvailableAvds(sdkRoot, outputChannel) {
    const avdManagerPath = discoverAvdManagerPath(sdkRoot, outputChannel);

    if (avdManagerPath) {
        try {
            const avdOutput = await execCommand(avdManagerPath, ['list', 'avd'], outputChannel);
            return { success: true, avds: parseAvdList(avdOutput) };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            outputChannel.appendLine(`avdmanager list avd failed (${message}), falling back to emulator -list-avds.`);
        }
    }

    const emulatorPath = discoverEmulatorPath(sdkRoot, outputChannel);

    if (emulatorPath) {
        try {
            const emulatorOutput = await execCommand(emulatorPath, ['-list-avds'], outputChannel);
            return { success: true, avds: parseEmulatorListAvds(emulatorOutput) };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            outputChannel.appendLine(`emulator -list-avds also failed: ${message}`);
            return { success: false, avds: [], error: message };
        }
    }

    const noPathError = 'Neither avdmanager nor emulator binary could be found. Configure devContainerHostControl.androidSdkPath or install Android command-line tools.';
    outputChannel.appendLine(noPathError);
    return { success: false, avds: [], error: noPathError };
}

// ── Tree view ──────────────────────────────────────────────────────────────

class DeviceTreeItem extends vscode.TreeItem {
    constructor(device) {
        const label = device.productModel ?? device.serialNumber;
        super(label, vscode.TreeItemCollapsibleState.None);
        this.description = device.state === 'device' ? 'Connected' : device.state;
        this.tooltip = `Serial: ${device.serialNumber}\nState: ${device.state}`;
        this.iconPath = new vscode.ThemeIcon(
            device.serialNumber.startsWith('emulator') ? 'vm' : 'device-mobile');
        this.contextValue = 'androidDevice';
    }
}

class AvdTreeItem extends vscode.TreeItem {
    constructor(avd) {
        super(avd.name, vscode.TreeItemCollapsibleState.None);
        this.description = avd.apiLevel ? `API ${avd.apiLevel}` : (avd.target ?? '');
        this.tooltip = [
            `Name: ${avd.name}`,
            avd.target ? `Target: ${avd.target}` : undefined,
            avd.apiLevel ? `API level: ${avd.apiLevel}` : undefined,
        ].filter(Boolean).join('\n');
        this.iconPath = new vscode.ThemeIcon('vm-outline');
        this.contextValue = 'androidAvd';
    }
}

class AndroidControlRootItem extends vscode.TreeItem {
    constructor(label, iconId, children) {
        super(label, vscode.TreeItemCollapsibleState.Expanded);
        this.iconPath = new vscode.ThemeIcon(iconId);
        this.children = children;
    }
}

class AndroidTreeDataProvider {
    constructor() {
        this.onDidChangeTreeDataEmitter = new vscode.EventEmitter();
        this.onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;
        this.connectedDevices = [];
        this.availableAvds = [];
        this.devicesLoaded = false;
        this.avdsLoaded = false;
    }

    updateDevices(devices) {
        this.connectedDevices = devices;
        this.devicesLoaded = true;
        this.onDidChangeTreeDataEmitter.fire(undefined);
    }

    updateAvds(avds) {
        this.availableAvds = avds;
        this.avdsLoaded = true;
        this.onDidChangeTreeDataEmitter.fire(undefined);
    }

    getTreeItem(element) {
        return element;
    }

    getChildren(element) {
        if (element instanceof AndroidControlRootItem) {
            return Promise.resolve(element.children);
        }

        const deviceLabel = this.devicesLoaded
            ? `Connected Devices (${this.connectedDevices.length})`
            : 'Connected Devices (loading…)';
        const avdLabel = this.avdsLoaded
            ? `Available Emulators (${this.availableAvds.length})`
            : 'Available Emulators (loading…)';

        const devicesRoot = new AndroidControlRootItem(
            deviceLabel,
            'device-mobile',
            this.connectedDevices.map((device) => new DeviceTreeItem(device)));

        const avdsRoot = new AndroidControlRootItem(
            avdLabel,
            'vm',
            this.availableAvds.map((avd) => new AvdTreeItem(avd)));

        return Promise.resolve([devicesRoot, avdsRoot]);
    }
}

// ── Status bar ─────────────────────────────────────────────────────────────

function updateStatusBar(statusBarItem, devices) {
    const connectedCount = devices.filter((device) => device.state === 'device').length;
    const devicePluralSuffix = connectedCount === 1 ? '' : 's';

    const tooltip = connectedCount === 0
        ? 'No connected Android devices. Click to refresh.'
        : `${connectedCount} Android device${devicePluralSuffix} connected. Click to refresh.`;

    if (connectedCount === 0) {
        statusBarItem.text = '$(device-mobile) No devices';
        statusBarItem.backgroundColor = undefined;
    } else {
        statusBarItem.text = `$(device-mobile) ${connectedCount} connected`;
        statusBarItem.backgroundColor = undefined;
    }

    statusBarItem.tooltip = tooltip;
}

// ── Commands ───────────────────────────────────────────────────────────────

async function handleDetectDevices(outputChannel, androidState) {
    const result = await getConnectedDevices(androidState.adbPath, outputChannel);
    androidState.treeProvider.updateDevices(result.devices);
    updateStatusBar(androidState.statusBarItem, result.devices);

    if (!result.success) {
        void vscode.window.showErrorMessage(`Failed to detect devices: ${result.error}`);
        return;
    }

    if (result.devices.length === 0) {
        void vscode.window.showInformationMessage('No Android devices or emulators currently connected.');
    } else {
        const deviceSummary = result.devices
            .map((device) => device.productModel ?? device.serialNumber)
            .join(', ');
        void vscode.window.showInformationMessage(`${result.devices.length} Android device(s) connected: ${deviceSummary}`);
    }
}

async function handleListEmulators(outputChannel, androidState) {
    const result = await getAvailableAvds(androidState.sdkRoot, outputChannel);
    androidState.treeProvider.updateAvds(result.avds);

    if (!result.success) {
        void vscode.window.showErrorMessage(`Failed to list emulators: ${result.error}`);
        return;
    }

    if (result.avds.length === 0) {
        const createNow = 'Create Emulator';
        const selection = await vscode.window.showInformationMessage('No Android Virtual Devices configured. Create one?', createNow);

        if (selection === createNow) {
            await vscode.commands.executeCommand(createEmulatorCommandId);
        }

        return;
    }

    const items = result.avds.map((avd) => ({
        label: avd.name,
        description: avd.apiLevel ? `API ${avd.apiLevel}` : (avd.target ?? ''),
        detail: avd.target,
    }));

    void vscode.window.showQuickPick(items, {
        title: 'Available Android Emulators',
        placeHolder: 'Select an emulator to start it, or close to dismiss',
        matchOnDescription: true,
    }).then(async (selected) => {
        if (selected) {
            await handleStartEmulatorByName(outputChannel, androidState, selected.label);
        }
    });
}

function trackEmulatorSpawnFailure(emulatorProcess, emulatorPath, outputChannel) {
    let failure = null;
    let succeeded = false;
    let resolveFailure = () => undefined;
    const failurePromise = new Promise((resolve) => {
        resolveFailure = resolve;
    });
    const recordFailure = (message) => {
        // Once the booted device has been found (markSucceeded), a late
        // emulator-process exit is not a spawn failure: the emulator
        // forks/detaches and its launcher can exit after a successful
        // boot, and recording it would only surface a spurious failure.
        if (!failure && !succeeded) {
            failure = message;
            outputChannel.appendLine(`Failed to launch emulator process '${emulatorPath}': ${message}`);
            resolveFailure(failure);
        }
    };

    // Without an error listener a broken/non-executable emulator binary
    // crashes the extension host with an unhandled ChildProcess error event
    // instead of surfacing as a diagnosable launch failure. Recording the
    // failure also lets the boot poll fail fast instead of waiting out the
    // full startup timeout for a process that never started.
    emulatorProcess.on('error', (error) => {
        recordFailure(error instanceof Error ? error.message : String(error));
    });
    emulatorProcess.on('exit', (code, signal) => {
        if (code !== 0 && code !== null) {
            recordFailure(`emulator process exited with code ${code} before the device appeared`);
        } else if (signal) {
            recordFailure(`emulator process was terminated by signal ${signal} before the device appeared`);
        }
    });

    return {
        getFailure: () => failure,
        failurePromise,
        markSucceeded: () => {
            succeeded = true;
        },
    };
}

async function pollUntilEmulatorBooted(adbPath, avdName, outputChannel, existingEmulatorSerialNumbers = new Set(), spawnFailureTracker = undefined, cancellationToken = undefined) {
    const startTime = Date.now();

    const findBootedEmulatorDevice = async () => {
        try {
            const devicesOutput = await execCommand(adbPath, ['devices'], outputChannel);
            const devices = parseAdbDevices(devicesOutput);
            return devices.find((device) =>
                device.serialNumber.startsWith('emulator-')
                && device.state === 'device'
                && !existingEmulatorSerialNumbers.has(device.serialNumber));
        } catch (error) {
            // Ignore polling errors; keep waiting.
            const message = error instanceof Error ? error.message : String(error);
            outputChannel.appendLine(`Polling adb devices during emulator startup: ${message}`);
            return undefined;
        }
    };

    // A spawn failure can race a successful boot (the launcher exits
    // non-zero just as the device comes online). The found device wins:
    // re-list devices once when the failure is observed instead of
    // returning failure without ever looking.
    const resolveSpawnFailureRace = async () => {
        const racedDevice = await findBootedEmulatorDevice();

        if (racedDevice) {
            spawnFailureTracker?.markSucceeded?.();
            outputChannel.appendLine(`Emulator '${avdName}' is now online at ${racedDevice.serialNumber}.`);
            return racedDevice;
        }

        outputChannel.appendLine(`Emulator '${avdName}' spawn failed (${spawnFailureTracker.getFailure()}); not waiting for it to appear in adb.`);
        return undefined;
    };

    while (Date.now() - startTime < emulatorStartupTimeoutMilliseconds) {
        if (cancellationToken?.isCancellationRequested) {
            throw new Error(`Waiting for emulator '${avdName}' was cancelled.`);
        }

        if (spawnFailureTracker?.getFailure()) {
            return resolveSpawnFailureRace();
        }

        const pollWaits = [
            new Promise((resolve) => setTimeout(resolve, emulatorStartupPollIntervalMilliseconds)),
        ];

        if (spawnFailureTracker) {
            pollWaits.push(spawnFailureTracker.failurePromise);
        }

        if (cancellationToken?.onCancellationRequested) {
            pollWaits.push(new Promise((resolve) => {
                cancellationToken.onCancellationRequested(() => resolve('cancelled'));
            }));
        }

        const pollOutcome = await Promise.race(pollWaits);

        if (pollOutcome === 'cancelled' || cancellationToken?.isCancellationRequested) {
            throw new Error(`Waiting for emulator '${avdName}' was cancelled.`);
        }

        if (spawnFailureTracker?.getFailure()) {
            return resolveSpawnFailureRace();
        }

        const emulatorDevice = await findBootedEmulatorDevice();

        if (emulatorDevice) {
            spawnFailureTracker?.markSucceeded?.();
            outputChannel.appendLine(`Emulator '${avdName}' is now online at ${emulatorDevice.serialNumber}.`);
            return emulatorDevice;
        }
    }

    outputChannel.appendLine(`Emulator '${avdName}' did not appear within the startup timeout.`);
    return undefined;
}

// Spawn detached so VS Code does not wait for the emulator process to exit.
// Callers must validate avdName with isValidAvdName before reaching here.
function spawnEmulatorDetached(emulatorPath, avdName, outputChannel) {
    const emulatorProcess = childProcess.spawn(emulatorPath, ['-avd', avdName], {
        detached: true,
        stdio: 'ignore',
    });
    const spawnFailureTracker = trackEmulatorSpawnFailure(emulatorProcess, emulatorPath, outputChannel);
    emulatorProcess.unref();

    return { emulatorProcess, spawnFailureTracker };
}

async function handleStartEmulatorByName(outputChannel, androidState, avdName) {
    assertTrustedWorkspaceForWorkspaceWork('starting an Android emulator');

    if (!isValidAvdName(avdName)) {
        const message = `Cannot start emulator: '${avdName}' is not a valid AVD name.`;
        void vscode.window.showErrorMessage(message);
        outputChannel.appendLine(message);
        return;
    }

    const emulatorPath = discoverEmulatorPath(androidState.sdkRoot, outputChannel);

    if (!emulatorPath) {
        const message = 'Cannot start the emulator because the emulator binary could not be found. Check your Android SDK installation and the devContainerHostControl.androidSdkPath setting.';
        void vscode.window.showErrorMessage(message);
        outputChannel.appendLine(message);
        return;
    }

    const existingEmulatorSerialNumbers = await getConnectedEmulatorSerialNumbers(androidState.adbPath, outputChannel);

    outputChannel.appendLine(`Starting emulator AVD '${avdName}' using: ${emulatorPath}`);

    const { spawnFailureTracker } = spawnEmulatorDetached(emulatorPath, avdName, outputChannel);

    await vscode.window.withProgress(
        {
            location: vscode.ProgressLocation.Notification,
            title: `Starting Android emulator '${avdName}'`,
            cancellable: false,
        },
        async (progress) => {
            progress.report({ message: 'Making adb reachable from the dev container…' });
            await ensureAdbServerIsReachableFromDevContainer(androidState.adbPath, outputChannel);

            progress.report({ message: 'Waiting for device to appear…' });
            const bootedDevice = await pollUntilEmulatorBooted(
                androidState.adbPath,
                avdName,
                outputChannel,
                existingEmulatorSerialNumbers,
                spawnFailureTracker,
            );

            if (spawnFailureTracker.getFailure()) {
                void vscode.window.showErrorMessage(`Failed to start emulator '${avdName}': ${spawnFailureTracker.getFailure()}`);
            } else if (bootedDevice) {
                progress.report({ message: 'Refreshing device list…' });
                const devicesResult = await getConnectedDevices(androidState.adbPath, outputChannel);
                androidState.treeProvider.updateDevices(devicesResult.devices);
                updateStatusBar(androidState.statusBarItem, devicesResult.devices);
                void vscode.window.showInformationMessage(`Emulator '${avdName}' is now connected (${bootedDevice.serialNumber}).`);
            } else {
                void vscode.window.showWarningMessage(`Emulator '${avdName}' was launched but did not appear in adb within the timeout. Check the emulator window.`);
            }
        });
}

async function handleStartEmulatorIfNeeded(outputChannel, androidState) {
    assertTrustedWorkspaceForWorkspaceWork('starting an Android emulator if needed');

    let lastDevices = [];

    if (androidState.adbPath) {
        // Poll briefly instead of trusting a single adb listing: right after an
        // adb server restart a USB phone can still be re-enumerating (or show up
        // as offline/unauthorized for a moment) and must not be missed in favor
        // of an unnecessary emulator start.
        for (let attemptIndex = 1; attemptIndex <= deviceDetectionAttemptCount; attemptIndex += 1) {
            const devicesResult = await getConnectedDevices(androidState.adbPath, outputChannel);
            lastDevices = devicesResult.devices;
            const readyDevice = findReadyDevice(lastDevices);

            if (readyDevice) {
                // Not swallowed here: this path's whole point is a device the
                // dev container can use, so a bridge-reachability failure
                // must surface instead of a false "ready" skip. (The
                // host-companion install path keeps its best-effort swallow.)
                await ensureAdbServerIsReachableFromDevContainer(androidState.adbPath, outputChannel);
                if (isPhysicalDevice(readyDevice)) {
                    outputChannel.appendLine(`Connected physical Android device '${readyDevice.productModel ?? readyDevice.serialNumber}' (${readyDevice.serialNumber}) found. Skipping emulator start.`);
                } else {
                    outputChannel.appendLine('Android emulator already connected. Skipping emulator start.');
                }

                return;
            }

            if (attemptIndex < deviceDetectionAttemptCount) {
                outputChannel.appendLine(`No ready Android device yet (attempt ${attemptIndex}/${deviceDetectionAttemptCount}). Waiting briefly before retrying device detection…`);
                await new Promise((resolve) => setTimeout(resolve, deviceDetectionPollIntervalMilliseconds));
            }
        }

        if (lastDevices.some(isPhysicalDevice)) {
            outputChannel.appendLine('A physical Android device is connected but not ready for USB debugging. The device selection will surface it instead of silently starting an emulator.');
            await handleStartEmulator(outputChannel, androidState);
            return;
        }
    }

    const avdsResult = await getAvailableAvds(androidState.sdkRoot, outputChannel);
    androidState.treeProvider.updateAvds(avdsResult.avds);

    if (!avdsResult.success || avdsResult.avds.length === 0) {
        await handleStartEmulator(outputChannel, androidState);
        return;
    }

    // Re-query devices before any auto-spawn: a phone plugged in (or
    // authorised) while the AVD list was fetched must win over starting an
    // emulator the developer no longer needs.
    if (androidState.adbPath) {
        const refreshedDevicesResult = await getConnectedDevices(androidState.adbPath, outputChannel);
        const refreshedReadyDevice = findReadyDevice(refreshedDevicesResult.devices);

        if (refreshedReadyDevice) {
            await ensureAdbServerIsReachableFromDevContainer(androidState.adbPath, outputChannel);
            outputChannel.appendLine(`Connected Android device '${refreshedReadyDevice.serialNumber}' found on re-query before emulator start. Skipping emulator start.`);
            return;
        }

        if (refreshedDevicesResult.devices.some(isPhysicalDevice)) {
            outputChannel.appendLine('A physical Android device appeared on re-query before emulator start. The device selection will surface it instead of silently starting an emulator.');
            await handleStartEmulator(outputChannel, androidState);
            return;
        }
    }

    // Auto-select when exactly one AVD is configured — no Quick Pick needed.
    if (avdsResult.avds.length === 1) {
        outputChannel.appendLine(`Auto-selecting the only available AVD: ${avdsResult.avds[0].name}`);
        await handleStartEmulatorByName(outputChannel, androidState, avdsResult.avds[0].name);
        return;
    }

    await handleStartEmulator(outputChannel, androidState);
}

async function handleStartEmulator(outputChannel, androidState) {
    assertTrustedWorkspaceForWorkspaceWork('starting an Android emulator');

    const avdsResult = await getAvailableAvds(androidState.sdkRoot, outputChannel);
    androidState.treeProvider.updateAvds(avdsResult.avds);

    const devicesResult = androidState.adbPath
        ? await getConnectedDevices(androidState.adbPath, outputChannel)
        : { success: false, devices: [] };
    const physicalDevices = devicesResult.devices.filter(isPhysicalDevice);
    const hasAvds = avdsResult.success && avdsResult.avds.length > 0;

    if (!hasAvds && physicalDevices.length === 0) {
        const createNow = 'Create Emulator';
        const selection = await vscode.window.showWarningMessage(
            'No Android Virtual Devices configured. Create one first.',
            createNow);

        if (selection === createNow) {
            await vscode.commands.executeCommand(createEmulatorCommandId);
        }

        return;
    }

    // Auto-select when exactly one AVD is configured and no physical device is
    // connected — no Quick Pick needed.
    if (hasAvds && avdsResult.avds.length === 1 && physicalDevices.length === 0) {
        outputChannel.appendLine(`Auto-selecting the only available AVD: ${avdsResult.avds[0].name}`);
        await handleStartEmulatorByName(outputChannel, androidState, avdsResult.avds[0].name);
        return;
    }

    // Surface connected physical devices first so a plugged-in phone is visible
    // (and directly usable) instead of being hidden behind the AVD list.
    const physicalItems = physicalDevices.map((device) => ({
        label: `${device.productModel ?? device.serialNumber} (${device.serialNumber})`,
        description: device.state === 'device'
            ? 'Connected physical device'
            : `Physical device · USB debugging ${device.state}`,
        detail: device.state === 'device'
            ? 'Use this phone instead of starting an emulator'
            : 'Unlock the phone and allow USB debugging, then retry',
        deviceSerialNumber: device.serialNumber,
        deviceState: device.state,
    }));
    const avdItems = (hasAvds ? avdsResult.avds : []).map((avd) => ({
        label: avd.name,
        description: avd.apiLevel ? `API ${avd.apiLevel}` : (avd.target ?? ''),
    }));
    // A connected-but-not-ready phone must not dead-end the picker: offer an
    // explicit escape hatch that starts a configured AVD instead. Only when
    // no physical device is already in the ready state — a ready phone is
    // directly selectable above and needs no escape hatch.
    const startEmulatorAnywayItems = hasAvds && physicalDevices.length > 0 && !physicalDevices.some((device) => device.state === 'device')
        ? [{
            label: 'Start an emulator anyway',
            description: 'Start a configured AVD instead of using the connected phone',
            startEmulatorAnyway: true,
        }]
        : [];

    const selected = await vscode.window.showQuickPick([...physicalItems, ...avdItems, ...startEmulatorAnywayItems], {
        title: 'Start Android Emulator',
        placeHolder: physicalDevices.length > 0
            ? 'Select an AVD to start, or use a connected physical device'
            : 'Select an AVD to start',
        matchOnDescription: true,
    });

    if (!selected) {
        return;
    }

    if (selected.deviceSerialNumber) {
        if (selected.deviceState === 'device') {
            // Revalidate the selection against current device state: the
            // phone may have been unplugged or de-authorised while the
            // picker was open, and the picker's snapshot must not turn
            // into a false success.
            const revalidatedDevicesResult = androidState.adbPath
                ? await getConnectedDevices(androidState.adbPath, outputChannel)
                : { success: false, devices: [] };
            const revalidatedDevice = revalidatedDevicesResult.devices.find((device) => device.serialNumber === selected.deviceSerialNumber);

            if (!revalidatedDevice || revalidatedDevice.state !== 'device') {
                const message = `Android physical device '${selected.deviceSerialNumber}' is no longer ready (state: ${revalidatedDevice?.state ?? 'not connected'}). Unlock the phone and allow USB debugging for this machine, then retry. No emulator was started.`;
                outputChannel.appendLine(message);
                void vscode.window.showWarningMessage(message);
                return;
            }

            outputChannel.appendLine(`Using connected physical Android device '${selected.deviceSerialNumber}'. Skipping emulator start.`);
            try {
                await ensureAdbServerIsReachableFromDevContainer(androidState.adbPath, outputChannel);
            } catch (error) {
                // Same guidance/escape as the not-ready branch below: a
                // ready phone whose adb server cannot be made reachable
                // from the dev container is reported, not crashed on.
                const message = error instanceof Error ? error.message : String(error);
                const guidance = `Android physical device '${selected.deviceSerialNumber}' is ready, but the host adb server could not be made reachable from the dev container (${message}). Run 'adb kill-server && adb -a start-server' on the host, then retry. No emulator was started.`;
                outputChannel.appendLine(guidance);
                void vscode.window.showWarningMessage(guidance);
                return;
            }

            androidState.treeProvider.updateDevices(revalidatedDevicesResult.devices);
            updateStatusBar(androidState.statusBarItem, revalidatedDevicesResult.devices);
            void vscode.window.showInformationMessage(`Using connected Android device '${selected.deviceSerialNumber}'. Skipping emulator start.`);
            return;
        }

        const message = `Android physical device '${selected.deviceSerialNumber}' is not ready yet (USB debugging state: ${selected.deviceState}). Unlock the phone and allow USB debugging for this machine, then retry — or choose "Start an emulator anyway" above. No emulator was started.`;
        outputChannel.appendLine(message);
        void vscode.window.showWarningMessage(message);
        return;
    }

    if (selected.startEmulatorAnyway) {
        if (avdsResult.avds.length === 1) {
            await handleStartEmulatorByName(outputChannel, androidState, avdsResult.avds[0].name);
            return;
        }

        const avdSelected = await vscode.window.showQuickPick(avdItems, {
            title: 'Start Android Emulator',
            placeHolder: 'Select an AVD to start',
            matchOnDescription: true,
        });
        if (avdSelected) {
            await handleStartEmulatorByName(outputChannel, androidState, avdSelected.label);
        }

        return;
    }

    await handleStartEmulatorByName(outputChannel, androidState, selected.label);
}

function discoverSdkManagerPath(sdkRoot) {
    if (!sdkRoot) {
        return undefined;
    }

    const candidates = [
        path.join(sdkRoot, 'cmdline-tools', 'latest', 'bin', process.platform === 'win32' ? 'sdkmanager.bat' : 'sdkmanager'),
        path.join(sdkRoot, 'cmdline-tools', 'bin', process.platform === 'win32' ? 'sdkmanager.bat' : 'sdkmanager'),
        path.join(sdkRoot, 'tools', 'bin', process.platform === 'win32' ? 'sdkmanager.bat' : 'sdkmanager'),
    ];

    for (const candidate of candidates) {
        try {
            fileSystemSync.accessSync(candidate);
            return candidate;
        } catch {
            // Continue.
        }
    }

    return undefined;
}

async function promptForAvdName() {
    return vscode.window.showInputBox({
        title: 'Create Android Emulator — Step 1 of 2: Name',
        prompt: 'Enter a name for the new Android Virtual Device',
        placeHolder: 'e.g. Pixel_9_API36',
        validateInput: (value) => isValidAvdName(value)
            ? undefined
            : 'Name must start with a letter or digit and contain only letters, digits, spaces, dots, underscores, hyphens, or plus signs.',
    });
}

async function promptForInstalledSystemImage(sdkManagerPath, outputChannel) {
    if (!sdkManagerPath) {
        return undefined;
    }

    try {
        outputChannel.appendLine('Listing installed system images via sdkmanager…');
        const sdkManagerOutput = await execCommand(sdkManagerPath, ['--list_installed'], outputChannel, 30_000);
        const imageLines = sdkManagerOutput
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line.startsWith('system-images;'));

        if (imageLines.length === 0) {
            return undefined;
        }

        const items = imageLines.map((imageLine) => {
            const [packageName = imageLine] = imageLine.split(/\s+/);
            return { label: packageName };
        });

        const selected = await vscode.window.showQuickPick(items, {
            title: 'Create Android Emulator — Step 2 of 2: System Image',
            placeHolder: 'Select an installed system image',
            matchOnDescription: true,
        });

        return selected ? selected.label : null;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine(`sdkmanager --list_installed failed: ${message}. Falling back to manual entry.`);
        return undefined;
    }
}

async function promptForFallbackSystemImage() {
    const commonImages = [
        { label: 'system-images;android-36;google_apis_playstore;x86_64', description: 'API 36 — Google Play Store (x86_64)' },
        { label: 'system-images;android-35;google_apis_playstore;x86_64', description: 'API 35 — Google Play Store (x86_64)' },
        { label: 'system-images;android-34;google_apis_playstore;x86_64', description: 'API 34 — Google Play Store (x86_64)' },
        { label: 'system-images;android-36;google_apis;x86_64', description: 'API 36 — Google APIs (x86_64)' },
        { label: '$(pencil) Enter manually…', description: '' },
    ];

    const imageSelection = await vscode.window.showQuickPick(commonImages, {
        title: 'Create Android Emulator — Step 2 of 2: System Image',
        placeHolder: 'Select a system image package path',
        matchOnDescription: true,
    });

    if (!imageSelection) {
        return undefined;
    }

    if (!imageSelection.label.includes('Enter manually')) {
        return imageSelection.label;
    }

    const manualEntry = await vscode.window.showInputBox({
        title: 'Create Android Emulator — System Image',
        prompt: 'Enter the full system image package path',
        placeHolder: 'e.g. system-images;android-36;google_apis_playstore;x86_64',
        validateInput: (value) => isValidSystemImage(value) ? undefined : 'Must match system-images;<abi>;<tag>;<arch> — e.g. system-images;android-36;google_apis_playstore;x86_64',
    });

    return manualEntry ? manualEntry.trim() : undefined;
}

async function promptForSystemImageSelection(sdkManagerPath, outputChannel) {
    const installedSystemImage = await promptForInstalledSystemImage(sdkManagerPath, outputChannel);

    if (installedSystemImage === null) {
        return undefined;
    }

    if (typeof installedSystemImage === 'string') {
        return installedSystemImage;
    }

    return promptForFallbackSystemImage();
}

async function confirmCreateAvd(avdName, systemImage) {
    const confirmSelection = await vscode.window.showWarningMessage(
        `Create AVD '${avdName}' using system image '${systemImage}'?`,
        { modal: true },
        'Create');

    return confirmSelection === 'Create';
}

async function createAvdAndRefresh(avdManagerPath, avdName, systemImage, outputChannel, androidState) {
    await vscode.window.withProgress(
        {
            location: vscode.ProgressLocation.Notification,
            title: `Creating Android emulator '${avdName}'`,
            cancellable: false,
        },
        async (progress) => {
            progress.report({ message: 'Running avdmanager…' });
            await execCommand(
                avdManagerPath,
                ['create', 'avd', '-n', avdName, '-k', systemImage, '--force'],
                outputChannel,
                60_000);

            progress.report({ message: 'Refreshing emulator list…' });
            const avdsResult = await getAvailableAvds(androidState.sdkRoot, outputChannel);
            androidState.treeProvider.updateAvds(avdsResult.avds);
        });
}

async function handleCreateEmulator(outputChannel, androidState) {
    assertTrustedWorkspaceForWorkspaceWork('creating an Android emulator');

    const avdManagerPath = discoverAvdManagerPath(androidState.sdkRoot, outputChannel);
    const sdkManagerPath = discoverSdkManagerPath(androidState.sdkRoot);

    if (!avdManagerPath) {
        void vscode.window.showErrorMessage('avdmanager could not be found. Install Android command-line tools and configure devContainerHostControl.androidSdkPath.');
        return;
    }

    const avdName = await promptForAvdName();

    if (!avdName) {
        return;
    }

    const systemImage = await promptForSystemImageSelection(sdkManagerPath, outputChannel);

    if (!systemImage) {
        return;
    }

    const trimmedAvdName = avdName.trim();

    if (!isValidAvdName(trimmedAvdName) || !isValidSystemImage(systemImage)) {
        void vscode.window.showErrorMessage('Invalid AVD name or system image. Refusing to create the emulator.');
        return;
    }

    const shouldCreateAvd = await confirmCreateAvd(trimmedAvdName, systemImage);

    if (!shouldCreateAvd) {
        return;
    }

    try {
        await createAvdAndRefresh(avdManagerPath, trimmedAvdName, systemImage, outputChannel, androidState);

        void vscode.window.showInformationMessage(`Android emulator '${trimmedAvdName}' created successfully.`);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine(`Failed to create emulator: ${message}`);
        void vscode.window.showErrorMessage(`Failed to create emulator '${trimmedAvdName}': ${message}`);
    }
}

async function handleRefreshAndroidStatus(outputChannel, androidState) {
    const [devicesResult, avdsResult] = await Promise.all([
        getConnectedDevices(androidState.adbPath, outputChannel),
        getAvailableAvds(androidState.sdkRoot, outputChannel),
    ]);

    androidState.treeProvider.updateDevices(devicesResult.devices);
    androidState.treeProvider.updateAvds(avdsResult.avds);
    updateStatusBar(androidState.statusBarItem, devicesResult.devices);
}

async function handleInstallBuiltAndroidApp(outputChannel, androidState) {
    assertTrustedWorkspaceForWorkspaceWork('installing the built Android app');

    const buildMetadata = await readAndroidBuildMetadata(outputChannel);
    const apkUri = getWorkspaceUriFromRelativePath(buildMetadata.apkRelativePath);

    if (!apkUri) {
        throw new Error(`Could not resolve the Android APK workspace URI from '${buildMetadata.apkRelativePath}'.`);
    }

    try {
        await ensureAdbServerIsReachableFromDevContainer(androidState.adbPath, outputChannel);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine(`Continuing host-side Android install even though adb could not be reconfigured for dev-container reachability: ${message}`);
    }

    outputChannel.appendLine(`Reading built Android APK from ${apkUri.toString(true)}`);
    const apkFileContents = await vscode.workspace.fs.readFile(apkUri);
    const devicesResult = await getConnectedDevices(androidState.adbPath, outputChannel);
    const installTarget = choosePreferredInstallTarget(devicesResult.devices);

    if (!installTarget) {
        throw new Error('No connected Android device or emulator is available on the host for APK installation.');
    }

    // Private temp directory (mkdtemp = unpredictable name, 0700) instead of
    // a predictable name in the shared tmpdir, which another local user
    // could pre-plant as a symlink. The APK itself is written 0600.
    let temporaryApkDirectoryPath;
    let temporaryApkFilePath;

    try {
        temporaryApkDirectoryPath = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-container-host-control-apk-'));
        temporaryApkFilePath = path.join(
            temporaryApkDirectoryPath,
            `${sanitizeTemporaryFileNameSegment(buildMetadata.applicationId)}.apk`,
        );

        outputChannel.appendLine(`Copying APK to host-temporary file ${temporaryApkFilePath}`);

        await fs.writeFile(temporaryApkFilePath, Buffer.from(apkFileContents), { mode: 0o600 });

        await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: `Installing ${buildMetadata.applicationId} on ${installTarget.serialNumber}`,
                cancellable: false,
            },
            async (progress) => {
                progress.report({ message: 'Installing APK via host adb…' });
                try {
                    await execCommand(
                        androidState.adbPath,
                        ['-s', installTarget.serialNumber, 'install', '-r', '-t', temporaryApkFilePath],
                        outputChannel,
                        apkInstallTimeoutMilliseconds,
                    );
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    const isStorageFailure = message.includes('INSTALL_FAILED_INSUFFICIENT_STORAGE');
                    const isSignatureMismatch = message.includes('INSTALL_FAILED_UPDATE_INCOMPATIBLE');

                    if (!isStorageFailure && !isSignatureMismatch) {
                        throw error;
                    }

                    if (isStorageFailure) {
                        outputChannel.appendLine(`Host adb install reported INSTALL_FAILED_INSUFFICIENT_STORAGE. Uninstalling '${buildMetadata.applicationId}' and retrying a clean install.`);
                        progress.report({ message: 'Freeing space and retrying install…' });
                    } else {
                        outputChannel.appendLine(`Host adb install reported INSTALL_FAILED_UPDATE_INCOMPATIBLE (signature mismatch). Uninstalling '${buildMetadata.applicationId}' and retrying a clean install.`);
                        progress.report({ message: 'Removing mismatched app signature and retrying install…' });
                    }

                    await execCommand(
                        androidState.adbPath,
                        ['-s', installTarget.serialNumber, 'uninstall', buildMetadata.applicationId],
                        outputChannel,
                        apkInstallTimeoutMilliseconds,
                    );

                    await execCommand(
                        androidState.adbPath,
                        ['-s', installTarget.serialNumber, 'install', '-t', temporaryApkFilePath],
                        outputChannel,
                        apkInstallTimeoutMilliseconds,
                    );
                }

                progress.report({ message: 'Configuring adb reverse for hosted API access…' });
                await execCommand(
                    androidState.adbPath,
                    ['-s', installTarget.serialNumber, 'reverse', `tcp:${hostedApiReversePort}`, `tcp:${hostedApiReversePort}`],
                    outputChannel,
                    appLaunchTimeoutMilliseconds,
                );

                progress.report({ message: 'Launching app via host adb…' });
                await execCommand(
                    androidState.adbPath,
                    ['-s', installTarget.serialNumber, 'shell', 'monkey', '-p', buildMetadata.applicationId, '-c', 'android.intent.category.LAUNCHER', '1'],
                    outputChannel,
                    appLaunchTimeoutMilliseconds,
                );
            },
        );

        void vscode.window.showInformationMessage(`Installed and launched '${buildMetadata.applicationId}' on ${installTarget.serialNumber}.`);
    } finally {
        if (temporaryApkFilePath) {
            try {
                await fs.unlink(temporaryApkFilePath);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                outputChannel.appendLine(`Could not remove temporary APK '${temporaryApkFilePath}': ${message}`);
            }
        }

        if (temporaryApkDirectoryPath) {
            try {
                await fs.rmdir(temporaryApkDirectoryPath);
            } catch {
                // Directory may already be gone; cleanup is best-effort.
            }
        }
    }
}

async function handleCaptureAndroidAppLogs(outputChannel, androidState) {
    assertTrustedWorkspaceForWorkspaceWork('capturing Android app logs');

    const buildMetadata = await readAndroidBuildMetadata(outputChannel);
    const devicesResult = await getConnectedDevices(androidState.adbPath, outputChannel);
    const logCaptureTarget = choosePreferredInstallTarget(devicesResult.devices);

    if (!logCaptureTarget) {
        throw new Error('No connected Android device or emulator is available on the host for log capture.');
    }

    const logcatOutput = await execCommand(
        androidState.adbPath,
        ['-s', logCaptureTarget.serialNumber, 'logcat', '-d', '-b', 'main', '-b', 'system', '-b', 'crash', '-v', 'threadtime'],
        outputChannel,
        logcatCaptureTimeoutMilliseconds,
        logcatCaptureMaxBufferBytes,
    );

    const filteredLogLines = filterAndroidLogcatOutput(logcatOutput, buildMetadata.applicationId);
    const logSnapshotDocument = [
        `CapturedAtUtc: ${new Date().toISOString()}`,
        `DeviceSerial: ${logCaptureTarget.serialNumber}`,
        `ApplicationId: ${buildMetadata.applicationId}`,
        '',
        'NOTE: the full logcat snapshot below may contain sensitive data',
        '(tokens, personal data, other apps\' logs). Treat this file as',
        'sensitive: do not commit it or share it unredacted.',
        '',
        '## Filtered highlights',
        filteredLogLines.length > 0 ? filteredLogLines.join('\n') : '(No filtered log lines matched the current application heuristics.)',
        '',
        '## Full logcat snapshot',
        logcatOutput,
    ].join('\n');

    const logSnapshotUri = await writeWorkspaceTextDocument(
        androidLogcatRuntimeStateRelativePathSegments,
        logSnapshotDocument,
        outputChannel,
    );

    void vscode.window.showInformationMessage(`Captured Android logs for '${buildMetadata.applicationId}' to ${logSnapshotUri.path}.`);
}

// ── Language model tools ───────────────────────────────────────────────────

function createLanguageModelJsonResult(summaryText, structuredValue) {
    return new vscode.LanguageModelToolResult([
        new vscode.LanguageModelTextPart(summaryText),
        vscode.LanguageModelDataPart.json(structuredValue),
    ]);
}

class GetAndroidDevicesTool {
    constructor(outputChannel, getAndroidState) {
        this.outputChannel = outputChannel;
        this.getAndroidState = getAndroidState;
    }

    async prepareInvocation(_options, _token) {
        return {
            invocationMessage: 'Detecting connected Android devices',
            confirmationMessages: {
                title: 'Detect connected Android devices',
                message: new vscode.MarkdownString('Run `adb devices -l` on the host to list all connected Android devices and emulators. Read-only — does not start or stop anything.'),
            },
        };
    }

    async invoke(_options, _token) {
        const androidState = this.getAndroidState();
        const result = await getConnectedDevices(androidState.adbPath, this.outputChannel);

        androidState.treeProvider.updateDevices(result.devices);
        updateStatusBar(androidState.statusBarItem, result.devices);

        const structuredResult = {
            kind: 'android-devices',
            toolName: getAndroidDevicesToolName,
            success: result.success,
            adbPath: androidState.adbPath,
            deviceCount: result.devices.length,
            connectedCount: result.devices.filter((device) => device.state === 'device').length,
            devices: result.devices,
            error: result.error ?? null,
        };

        const summaryText = result.success
            ? `Found ${result.devices.length} Android device(s): ${result.devices.map((device) => device.productModel ?? device.serialNumber).join(', ') || 'none connected'}.`
            : `Failed to list Android devices: ${result.error}`;

        return createLanguageModelJsonResult(summaryText, structuredResult);
    }
}

class ListAndroidAvdEmulatorsTool {
    constructor(outputChannel, getAndroidState) {
        this.outputChannel = outputChannel;
        this.getAndroidState = getAndroidState;
    }

    async prepareInvocation(_options, _token) {
        return {
            invocationMessage: 'Listing available Android emulators',
            confirmationMessages: {
                title: 'List available Android AVD emulators',
                message: new vscode.MarkdownString('Run `avdmanager list avd` (or `emulator -list-avds`) on the host to enumerate available Android Virtual Devices. Read-only — does not modify anything.'),
            },
        };
    }

    async invoke(_options, _token) {
        const androidState = this.getAndroidState();
        const result = await getAvailableAvds(androidState.sdkRoot, this.outputChannel);

        androidState.treeProvider.updateAvds(result.avds);

        const structuredResult = {
            kind: 'android-avd-list',
            toolName: listAndroidAvdEmulatorsToolName,
            success: result.success,
            sdkRoot: androidState.sdkRoot ?? null,
            avdCount: result.avds.length,
            avds: result.avds,
            error: result.error ?? null,
        };

        const summaryText = result.success
            ? `Found ${result.avds.length} Android Virtual Device(s): ${result.avds.map((avd) => avd.name).join(', ') || 'none configured'}.`
            : `Failed to list Android Virtual Devices: ${result.error}`;

        return createLanguageModelJsonResult(summaryText, structuredResult);
    }
}

class StartAndroidEmulatorTool {
    constructor(outputChannel, getAndroidState) {
        this.outputChannel = outputChannel;
        this.getAndroidState = getAndroidState;
    }

    async prepareInvocation(options, _token) {
        const avdName = options?.input?.avdName ?? '(unknown)';
        const confirmationMessage = new vscode.MarkdownString(`Start the Android Virtual Device named:`);
        confirmationMessage.appendCodeblock(String(avdName), 'text');
        confirmationMessage.appendMarkdown('\nThis will launch the emulator process on the host machine and wait for it to appear in adb.');

        return {
            invocationMessage: `Starting Android emulator '${avdName}'`,
            confirmationMessages: {
                title: 'Start Android emulator',
                message: confirmationMessage,
            },
        };
    }

    async invoke(options, token) {
        assertTrustedWorkspaceForWorkspaceWork('starting an Android emulator');

        if (token?.isCancellationRequested) {
            throw new Error('Starting the Android emulator was cancelled.');
        }

        const avdName = typeof options?.input?.avdName === 'string' ? options.input.avdName.trim() : '';

        if (!avdName) {
            throw new Error('avdName is required and must be a non-empty string.');
        }

        if (!isValidAvdName(avdName)) {
            const errorMessage = `avdName '${avdName}' is not a valid AVD name. Use list_android_avd_emulators to get an existing AVD name.`;
            return createLanguageModelJsonResult(errorMessage, {
                kind: 'android-emulator-start',
                toolName: startAndroidEmulatorToolName,
                avdName,
                success: false,
                error: errorMessage,
            });
        }

        const androidState = this.getAndroidState();
        const emulatorPath = discoverEmulatorPath(androidState.sdkRoot, this.outputChannel);

        if (!emulatorPath) {
            const errorMessage = 'emulator binary not found. Check the Android SDK installation and the devContainerHostControl.androidSdkPath setting.';
            return createLanguageModelJsonResult(errorMessage, {
                kind: 'android-emulator-start',
                toolName: startAndroidEmulatorToolName,
                avdName,
                success: false,
                error: errorMessage,
            });
        }

        // Fail fast on a mistyped name instead of spawning the emulator and
        // polling adb for the full startup timeout. Skipped when the AVD
        // list itself could not be read (the spawn/poll path reports that).
        const avdsResult = await getAvailableAvds(androidState.sdkRoot, this.outputChannel);

        if (avdsResult.success && !avdsResult.avds.some((avd) => avd.name === avdName)) {
            const errorMessage = `AVD '${avdName}' does not exist. Use list_android_avd_emulators to list available AVDs.`;
            return createLanguageModelJsonResult(errorMessage, {
                kind: 'android-emulator-start',
                toolName: startAndroidEmulatorToolName,
                avdName,
                success: false,
                error: errorMessage,
            });
        }

        this.outputChannel.appendLine(`Starting emulator AVD '${avdName}' detached.`);

        const existingEmulatorSerialNumbers = await getConnectedEmulatorSerialNumbers(androidState.adbPath, this.outputChannel);

        const { spawnFailureTracker } = spawnEmulatorDetached(emulatorPath, avdName, this.outputChannel);

        const bootedDevice = await pollUntilEmulatorBooted(
            androidState.adbPath,
            avdName,
            this.outputChannel,
            existingEmulatorSerialNumbers,
            spawnFailureTracker,
            token,
        );

        const devicesResult = await getConnectedDevices(androidState.adbPath, this.outputChannel);
        androidState.treeProvider.updateDevices(devicesResult.devices);
        updateStatusBar(androidState.statusBarItem, devicesResult.devices);

        const success = bootedDevice !== undefined;
        const spawnFailureMessage = spawnFailureTracker.getFailure();
        let emulatorStartError = null;
        if (!success) {
            emulatorStartError = spawnFailureMessage
                ? `Emulator '${avdName}' failed to start: ${spawnFailureMessage}`
                : `Emulator '${avdName}' was launched but did not appear in adb within ${emulatorStartupTimeoutMilliseconds / 1000}s.`;
        }
        const structuredResult = {
            kind: 'android-emulator-start',
            toolName: startAndroidEmulatorToolName,
            avdName,
            success,
            serialNumber: bootedDevice?.serialNumber ?? null,
            error: emulatorStartError,
        };

        const summaryText = success
            ? `Emulator '${avdName}' started and is connected at ${bootedDevice.serialNumber}.`
            : structuredResult.error;

        return createLanguageModelJsonResult(summaryText, structuredResult);
    }
}

class CreateAndroidEmulatorTool {
    constructor(outputChannel, getAndroidState) {
        this.outputChannel = outputChannel;
        this.getAndroidState = getAndroidState;
    }

    async prepareInvocation(options, _token) {
        const avdName = options?.input?.avdName ?? '(unknown)';
        const systemImage = options?.input?.systemImage ?? '(unknown)';
        const confirmationMessage = new vscode.MarkdownString(`Create a new Android Virtual Device:`);
        confirmationMessage.appendMarkdown('\n\n**Name**:');
        confirmationMessage.appendCodeblock(String(avdName), 'text');
        confirmationMessage.appendMarkdown('\n**System image**:');
        confirmationMessage.appendCodeblock(String(systemImage), 'text');
        confirmationMessage.appendMarkdown('\nThis runs `avdmanager create avd` on the host machine.');

        return {
            invocationMessage: `Creating Android emulator '${avdName}'`,
            confirmationMessages: {
                title: 'Create Android emulator',
                message: confirmationMessage,
            },
        };
    }

    async invoke(options, token) {
        assertTrustedWorkspaceForWorkspaceWork('creating an Android emulator');

        if (token?.isCancellationRequested) {
            throw new Error('Creating the Android emulator was cancelled.');
        }

        const avdName = typeof options?.input?.avdName === 'string' ? options.input.avdName.trim() : '';
        const systemImage = typeof options?.input?.systemImage === 'string' ? options.input.systemImage.trim() : '';

        if (!avdName) {
            throw new Error('avdName is required and must be a non-empty string.');
        }

        if (!systemImage) {
            throw new Error('systemImage is required and must be a non-empty string such as system-images;android-36;google_apis_playstore;x86_64.');
        }

        if (!isValidAvdName(avdName) || !isValidSystemImage(systemImage)) {
            const errorMessage = 'avdName or systemImage is invalid. avdName must start with a letter or digit; systemImage must match system-images;<abi>;<tag>;<arch>.';
            return createLanguageModelJsonResult(errorMessage, {
                kind: 'android-emulator-create',
                toolName: createAndroidEmulatorToolName,
                avdName,
                systemImage,
                success: false,
                error: errorMessage,
            });
        }

        const androidState = this.getAndroidState();
        const avdManagerPath = discoverAvdManagerPath(androidState.sdkRoot, this.outputChannel);

        if (!avdManagerPath) {
            const errorMessage = 'avdmanager not found. Install Android command-line tools and configure devContainerHostControl.androidSdkPath.';
            return createLanguageModelJsonResult(errorMessage, {
                kind: 'android-emulator-create',
                toolName: createAndroidEmulatorToolName,
                avdName,
                systemImage,
                success: false,
                error: errorMessage,
            });
        }

        try {
            await execCommand(
                avdManagerPath,
                ['create', 'avd', '-n', avdName, '-k', systemImage, '--force'],
                this.outputChannel,
                60_000);

            const avdsResult = await getAvailableAvds(androidState.sdkRoot, this.outputChannel);
            androidState.treeProvider.updateAvds(avdsResult.avds);

            const structuredResult = {
                kind: 'android-emulator-create',
                toolName: createAndroidEmulatorToolName,
                avdName,
                systemImage,
                success: true,
                error: null,
            };

            return createLanguageModelJsonResult(`Android Virtual Device '${avdName}' created successfully.`, structuredResult);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return createLanguageModelJsonResult(`Failed to create AVD '${avdName}': ${message}`, {
                kind: 'android-emulator-create',
                toolName: createAndroidEmulatorToolName,
                avdName,
                systemImage,
                success: false,
                error: message,
            });
        }
    }
}

// ── Extension lifecycle ────────────────────────────────────────────────────

function activate(context) {
    const outputChannel = vscode.window.createOutputChannel('Dev Container Host Control');
    context.subscriptions.push(outputChannel);

    // Discover host toolchain paths eagerly so all commands share the same resolved paths.
    const sdkRoot = discoverAndroidSdkRoot(outputChannel);
    const adbPath = discoverAdbPath(sdkRoot, outputChannel);

    const treeProvider = new AndroidTreeDataProvider();
    const treeView = vscode.window.createTreeView('devContainerHostControl.androidControlView', {
        treeDataProvider: treeProvider,
        showCollapseAll: false,
    });
    context.subscriptions.push(treeView);

    const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    statusBarItem.command = refreshAndroidStatusCommandId;
    statusBarItem.text = '$(device-mobile) Android';
    statusBarItem.tooltip = 'Android Control — click to refresh';
    statusBarItem.show();
    context.subscriptions.push(statusBarItem);

    // Shared mutable state bundle — passes resolved paths and shared UI references to command handlers.
    const androidState = { sdkRoot, adbPath, treeProvider, statusBarItem };

    const commandRegistrations = [
        vscode.commands.registerCommand(detectDevicesCommandId, async () => {
            await handleDetectDevices(outputChannel, androidState);
        }),
        vscode.commands.registerCommand(listEmulatorsCommandId, async () => {
            await handleListEmulators(outputChannel, androidState);
        }),
        vscode.commands.registerCommand(startEmulatorCommandId, async () => {
            await handleStartEmulator(outputChannel, androidState);
        }),
        vscode.commands.registerCommand(startEmulatorIfNeededCommandId, async () => {
            await handleStartEmulatorIfNeeded(outputChannel, androidState);
        }),
        vscode.commands.registerCommand(installBuiltAndroidAppCommandId, async () => {
            await handleInstallBuiltAndroidApp(outputChannel, androidState);
        }),
        vscode.commands.registerCommand(captureAndroidAppLogsCommandId, async () => {
            await handleCaptureAndroidAppLogs(outputChannel, androidState);
        }),
        vscode.commands.registerCommand(createEmulatorCommandId, async () => {
            await handleCreateEmulator(outputChannel, androidState);
        }),
        vscode.commands.registerCommand(refreshAndroidStatusCommandId, async () => {
            await handleRefreshAndroidStatus(outputChannel, androidState);
        }),
        vscode.commands.registerCommand(openDevContainerWorkspaceCommandId, async () => {
            await handleOpenDevContainerWorkspace(outputChannel);
        }),
        vscode.commands.registerCommand(openDevContainerWorktreeCommandId, async () => {
            await handleOpenDevContainerWorkspace(outputChannel, {
                includeCurrentCheckout: false,
                title: 'Prepare Dev Container Worktree Folder',
                placeHolder: 'Choose a new or existing host-side worktree folder to prepare for the dev-container workflow',
            });
        }),
    ];
    const languageModelToolRegistrations = [
        vscode.lm.registerTool(
            getAndroidDevicesToolName,
            new GetAndroidDevicesTool(outputChannel, () => androidState)),
        vscode.lm.registerTool(
            listAndroidAvdEmulatorsToolName,
            new ListAndroidAvdEmulatorsTool(outputChannel, () => androidState)),
        vscode.lm.registerTool(
            startAndroidEmulatorToolName,
            new StartAndroidEmulatorTool(outputChannel, () => androidState)),
        vscode.lm.registerTool(
            createAndroidEmulatorToolName,
            new CreateAndroidEmulatorTool(outputChannel, () => androidState)),
    ];

    context.subscriptions.push(...commandRegistrations, ...languageModelToolRegistrations);

    // Re-resolve the SDK/adb paths when the machine-scoped settings change,
    // instead of requiring a window reload (previously cached at activation).
    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration(async (event) => {
            if (!event.affectsConfiguration('devContainerHostControl')) {
                return;
            }

            androidState.sdkRoot = discoverAndroidSdkRoot(outputChannel);
            androidState.adbPath = discoverAdbPath(androidState.sdkRoot, outputChannel);
            outputChannel.appendLine(
                `Re-resolved Android SDK root: ${androidState.sdkRoot ?? '(not found)'}; adb path: ${androidState.adbPath}`);

            try {
                await handleRefreshAndroidStatus(outputChannel, androidState);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                outputChannel.appendLine(`Android status refresh after configuration change failed: ${message}`);
            }
        }),
    );

    // Perform an initial device + AVD refresh after a short startup delay.
    const startupRefreshTimeout = setTimeout(async () => {
        try {
            await handleRefreshAndroidStatus(outputChannel, androidState);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            outputChannel.appendLine(`Startup Android status refresh failed: ${message}`);
        }
    }, 2_000);

    context.subscriptions.push({ dispose: () => clearTimeout(startupRefreshTimeout) });

    // Auto-refresh device list every 10 seconds so the tree and status bar stay current.
    // If adb is unavailable (e.g. no Android SDK installed), repeated failures
    // would just spam the output channel and spawn a failing process forever:
    // stop polling after a few consecutive failures and point at the manual
    // Refresh Android Status command, which still works on demand.
    let isBackgroundRefreshInProgress = false;
    let consecutiveBackgroundRefreshFailures = 0;
    const deviceRefreshInterval = setInterval(async () => {
        if (isBackgroundRefreshInProgress) {
            return;
        }

        isBackgroundRefreshInProgress = true;

        try {
            const result = await getConnectedDevices(androidState.adbPath, outputChannel, { quiet: true });
            androidState.treeProvider.updateDevices(result.devices);
            updateStatusBar(androidState.statusBarItem, result.devices);

            // getConnectedDevices reports failures as success:false rather
            // than throwing, so count those here too — otherwise the
            // stop-after-repeated-failures guard below never triggers.
            if (result.success) {
                consecutiveBackgroundRefreshFailures = 0;
            } else {
                consecutiveBackgroundRefreshFailures += 1;
                outputChannel.appendLine(`Background device refresh failed (${consecutiveBackgroundRefreshFailures}): ${result.error}`);

                if (consecutiveBackgroundRefreshFailures >= 3) {
                    clearInterval(deviceRefreshInterval);
                    outputChannel.appendLine('Stopping background Android device refresh after repeated failures (adb may not be installed). Run the Refresh Android Status command to retry.');
                }
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            consecutiveBackgroundRefreshFailures += 1;
            outputChannel.appendLine(`Background device refresh failed (${consecutiveBackgroundRefreshFailures}): ${message}`);

            if (consecutiveBackgroundRefreshFailures >= 3) {
                clearInterval(deviceRefreshInterval);
                outputChannel.appendLine('Stopping background Android device refresh after repeated failures (adb may not be installed). Run the Refresh Android Status command to retry.');
            }
        } finally {
            isBackgroundRefreshInProgress = false;
        }
    }, deviceRefreshIntervalMilliseconds);

    context.subscriptions.push({ dispose: () => clearInterval(deviceRefreshInterval) });

    outputChannel.appendLine('Dev Container Host Control activated.');
    outputChannel.appendLine(`Android SDK root: ${sdkRoot ?? '(not found)'}`);
    outputChannel.appendLine(`adb path: ${adbPath}`);
}

function deactivate() {
    return undefined;
}

// Test helpers are exported only when the smoke-test launcher opts in via
// VSCODE_EXTENSION_TEST_HELPERS=1; the packaged VSIX never exposes them.
const testHelpersEnabled = process.env.VSCODE_EXTENSION_TEST_HELPERS === '1';

module.exports = {
    activate,
    deactivate,
    ...(testHelpersEnabled ? {
    __test: {
        choosePreferredInstallTarget,
        findReadyDevice,
        pollUntilEmulatorBooted,
        trackEmulatorSpawnFailure,
        getDefaultWorktreePath,
        getDevContainerWorkspaceLaneItems,
        getSelectableWorktreeItems,
        parseAdbDevices,
        parseWorktreeListPorcelainZero,
        pathIsInsideDirectory,
        requireDevContainerCheckout,
        resolveTargetWorktreePathInput,
        sanitizeBranchNameForPathSegment,
        execCommand,
        getConfiguredStringSetting,
        isValidAvdName,
        isValidBaseReference,
        isValidSystemImage,
        shouldExposeAdbServerToLocalNetwork,
    },
    } : {}),
};
