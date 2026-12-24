'use strict';

const childProcess = require('node:child_process');
const dnsPromises = require('node:dns/promises');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');

const startServerCommandId = 'workbench.mcp.startServer';
const autoStartServerSettingName = 'workspaceControl.mcpAutostart.servers';
const autoLaunchFullStackOnStartupSettingName = 'workspaceControl.autoLaunch.fullStackOnStartup';
const startFullStackCommandId = 'workspaceControl.startFullStack';
const startFullStackReusingBrowserTabsCommandId = 'workspaceControl.startFullStackReusingBrowserTabs';
const openExistingFullStackCommandId = 'workspaceControl.openExistingFullStack';
const startNamedDebugEntryCommandId = 'workspaceControl.startNamedDebugEntry';
const startFullStackWithAndroidCommandId = 'workspaceControl.startFullStackWithAndroid';
const installBuiltAndroidAppWorkspaceCommandId = 'workspaceControl.installBuiltAndroidApp';
const captureAndroidAppLogsWorkspaceCommandId = 'workspaceControl.captureAndroidAppLogs';
const getWorkspaceDebugEntriesToolName = 'get_workspace_debug_entries';
const getWorkspaceFullStackStatusToolName = 'get_workspace_full_stack_status';
const startWorkspaceNamedDebugEntryToolName = 'start_workspace_named_debug_entry';
const startWorkspaceFullStackToolName = 'start_workspace_full_stack';
const startWorkspaceFullStackReusingBrowserTabsToolName = 'start_workspace_full_stack_reusing_browser_tabs';
const openWorkspaceFullStackBrowserTabsToolName = 'open_workspace_full_stack_browser_tabs';
const retryDelayMilliseconds = [0, 5000];
const startupAutoLaunchDelayMilliseconds = 1500;
const runtimeStateDirectoryRelativePath = path.join('.vscode', '.runtime-state');
const fullStackRuntimeStateFileName = 'full-stack.json';
const browserTabStateFileName = 'browser-tabs.json';
const androidAdbBridgeRuntimeStateFileName = 'android-adb.json';
const androidLogcatRuntimeStateFileName = 'android-logcat.txt';
const browserTabStateWriterSource = 'extension:karolis-mauragas.dev-container-workspace-control';
const browserTabStateRefreshDelayMilliseconds = 250;
const endpointReadinessTimeoutMilliseconds = 1000;
const defaultDashboardAddress = 'http://localhost:15077';
const defaultWebApplicationAddress = 'http://localhost:5258';
const integratedDashboardLaunchConfigurationName = '🌐 Workspace Dashboard (integrated browser)';
const integratedWebLaunchConfigurationName = '🌐 Workspace Web (integrated browser)';
const fullStackLaunchConfigurationName = '🚀 Workspace: Full Stack';
const fullStackReuseLaunchConfigurationName = '🚀 Workspace: Full Stack (reuse browser tabs)';
const openExistingStackLaunchConfigurationName = '🌐 Full Stack: Open Existing Stack';
const fullStackWithAndroidLaunchConfigurationName = '🚀📱 Workspace: Full Stack + Android';
const fullStackRunningStatus = 'running';
const devContainerRemoteName = 'dev-container';
const androidAdbBridgeHosts = ['host.docker.internal'];
const androidAdbBridgePort = 5037;
const androidAdbBridgeProbeTimeoutMilliseconds = 1000;
const androidAdbBridgeProbeAttemptCount = 5;
const androidAdbBridgeProbeRetryDelayMilliseconds = 1000;

function normalizeConfiguredServerNames(configuredValue, settingName, outputChannel) {
    if (configuredValue === undefined) {
        return undefined;
    }

    if (!Array.isArray(configuredValue)) {
        outputChannel.appendLine(`${settingName} must be an array of server names. Skipping MCP startup.`);
        return [];
    }

    const serverNames = configuredValue
        .filter((value) => typeof value === 'string')
        .map((value) => value.trim())
        .filter((value) => value.length > 0);

    return [...new Set(serverNames)];
}

function getAutoStartServerNames(outputChannel) {
    const workspaceConfiguration = vscode.workspace.getConfiguration();
    const configuredServerNames = normalizeConfiguredServerNames(
        workspaceConfiguration.get(autoStartServerSettingName),
        autoStartServerSettingName,
        outputChannel);

    if (configuredServerNames !== undefined) {
        return configuredServerNames;
    }

    return [];
}

function shouldAutoLaunchFullStackOnStartup() {
    return vscode.workspace.getConfiguration().get(autoLaunchFullStackOnStartupSettingName, false) === true;
}

function isRunningInDevContainer() {
    return vscode.env.remoteName === devContainerRemoteName
        || process.env.REMOTE_CONTAINERS === 'true';
}

function getPrimaryWorkspaceFolder() {
    const [workspaceFolder] = vscode.workspace.workspaceFolders ?? [];
    return workspaceFolder;
}

function getWorkspaceRootPath() {
    const workspaceFolder = getPrimaryWorkspaceFolder();

    if (typeof workspaceFolder?.uri?.fsPath !== 'string' || workspaceFolder.uri.fsPath.length === 0) {
        return undefined;
    }

    return workspaceFolder.uri.fsPath;
}

function normalizeDebugConfigurationName(value) {
    if (typeof value === 'string') {
        return value.trim();
    }

    if (value && typeof value === 'object' && typeof value.debugConfigurationName === 'string') {
        return value.debugConfigurationName.trim();
    }

    return '';
}

function getCurrentDebugEntryPlatformKey() {
    switch (process.platform) {
        case 'win32':
            return 'windows';
        case 'darwin':
            return 'osx';
        case 'linux':
        default:
            return 'linux';
    }
}

function getPlatformSpecificDebugEntryPresentation(debugEntryDocument) {
    if (!debugEntryDocument || typeof debugEntryDocument !== 'object' || Array.isArray(debugEntryDocument)) {
        return {};
    }

    const platformKey = getCurrentDebugEntryPlatformKey();
    const platformDebugEntryDocument = debugEntryDocument[platformKey];

    if (!platformDebugEntryDocument || typeof platformDebugEntryDocument !== 'object' || Array.isArray(platformDebugEntryDocument)) {
        return {};
    }

    const { presentation } = platformDebugEntryDocument;

    if (!presentation || typeof presentation !== 'object' || Array.isArray(presentation)) {
        return {};
    }

    return presentation;
}

function getDebugEntryPresentation(debugEntryDocument) {
    if (!debugEntryDocument || typeof debugEntryDocument !== 'object' || Array.isArray(debugEntryDocument)) {
        return {};
    }

    const { presentation } = debugEntryDocument;

    if (!presentation || typeof presentation !== 'object' || Array.isArray(presentation)) {
        return getPlatformSpecificDebugEntryPresentation(debugEntryDocument);
    }

    const basePresentation = presentation;
    const platformPresentation = getPlatformSpecificDebugEntryPresentation(debugEntryDocument);

    return {
        ...basePresentation,
        ...platformPresentation,
    };
}

function getDebugEntryPresentationOrder(debugEntryDocument) {
    const presentation = getDebugEntryPresentation(debugEntryDocument);
    return typeof presentation.order === 'number'
        ? presentation.order
        : Number.MAX_SAFE_INTEGER;
}

function isDebugEntryHidden(debugEntryDocument) {
    const presentation = getDebugEntryPresentation(debugEntryDocument);
    return presentation.hidden === true;
}

function createDebugEntryMetadata(debugEntryDocument, debugEntryKind) {
    if (!debugEntryDocument || typeof debugEntryDocument !== 'object' || Array.isArray(debugEntryDocument)) {
        return null;
    }

    const debugConfigurationName = normalizeDebugConfigurationName(debugEntryDocument.name);
    if (debugConfigurationName.length === 0) {
        return null;
    }

    const debugType = typeof debugEntryDocument.type === 'string'
        ? debugEntryDocument.type.trim()
        : '';
    const debugEntryKindLabel = debugEntryKind === 'compound'
        ? 'Compound'
        : 'Configuration';

    let detail = 'Launch configuration';
    if (debugEntryKind === 'compound') {
        detail = 'Launch compound';
    } else if (debugType.length > 0) {
        detail = `Launch configuration (${debugType})`;
    }

    return {
        debugConfigurationName,
        debugEntryKind,
        debugEntryKindLabel,
        detail,
        isHidden: isDebugEntryHidden(debugEntryDocument),
        presentationOrder: getDebugEntryPresentationOrder(debugEntryDocument),
    };
}

function compareDebugEntries(leftDebugEntry, rightDebugEntry) {
    if (leftDebugEntry.presentationOrder !== rightDebugEntry.presentationOrder) {
        return leftDebugEntry.presentationOrder - rightDebugEntry.presentationOrder;
    }

    return leftDebugEntry.debugConfigurationName.localeCompare(rightDebugEntry.debugConfigurationName);
}

function getDuplicateDebugEntryNames(debugEntries) {
    const debugEntryNameCounts = new Map();

    for (const debugEntry of debugEntries) {
        const existingCount = debugEntryNameCounts.get(debugEntry.debugConfigurationName) ?? 0;
        debugEntryNameCounts.set(debugEntry.debugConfigurationName, existingCount + 1);
    }

    return [...debugEntryNameCounts.entries()]
        .filter(([, count]) => count > 1)
        .map(([debugConfigurationName]) => debugConfigurationName)
        .sort((leftName, rightName) => leftName.localeCompare(rightName));
}

function createWorkspaceFolderSnapshot(workspaceFolder) {
    if (!workspaceFolder) {
        return {
            workspaceFolderName: null,
            workspaceFolderPath: null,
            workspaceFolderIndex: null,
        };
    }

    return {
        workspaceFolderName: typeof workspaceFolder.name === 'string' ? workspaceFolder.name : null,
        workspaceFolderPath: typeof workspaceFolder.uri?.fsPath === 'string' ? workspaceFolder.uri.fsPath : null,
        workspaceFolderIndex: typeof workspaceFolder.index === 'number' ? workspaceFolder.index : null,
    };
}

function createDebugEntryCatalogResult(status, message, workspaceFolder, debugEntries, duplicateDebugEntryNames) {
    return {
        kind: 'debug-entry-catalog',
        status,
        message,
        ...createWorkspaceFolderSnapshot(workspaceFolder),
        debugEntries,
        duplicateDebugEntryNames,
    };
}

async function getVisibleDebugEntries(outputChannel) {
    const workspaceFolder = getPrimaryWorkspaceFolder();

    if (!workspaceFolder) {
        const message = 'Unable to inspect debug entries because no workspace folder is open.';
        outputChannel.appendLine(message);
        return createDebugEntryCatalogResult('unavailable', message, null, [], []);
    }

    const launchConfiguration = vscode.workspace.getConfiguration('launch', workspaceFolder.uri);
    const configuredDebugConfigurations = launchConfiguration.get('configurations', []);
    const configuredDebugCompounds = launchConfiguration.get('compounds', []);

    const configurationDocuments = Array.isArray(configuredDebugConfigurations)
        ? configuredDebugConfigurations
        : [];
    const compoundDocuments = Array.isArray(configuredDebugCompounds)
        ? configuredDebugCompounds
        : [];

    const debugEntries = [
        ...configurationDocuments.map((debugEntryDocument) => createDebugEntryMetadata(debugEntryDocument, 'configuration')),
        ...compoundDocuments.map((debugEntryDocument) => createDebugEntryMetadata(debugEntryDocument, 'compound')),
    ]
        .filter((debugEntry) => debugEntry !== null && !debugEntry.isHidden)
        .sort(compareDebugEntries);

    const duplicateDebugEntryNames = getDuplicateDebugEntryNames(debugEntries);
    const visibleDebugEntryLabel = debugEntries.length === 1
        ? 'entry'
        : 'entries';

    let message = `Found ${debugEntries.length} visible VS Code debug ${visibleDebugEntryLabel}.`;
    if (duplicateDebugEntryNames.length > 0) {
        message = `Found duplicate visible VS Code debug entry names: ${duplicateDebugEntryNames.join(', ')}.`;
    }

    outputChannel.appendLine(message);
    return createDebugEntryCatalogResult('ready', message, workspaceFolder, debugEntries, duplicateDebugEntryNames);
}

function buildVisibleDebugEntriesSummary(debugEntryCatalog) {
    if (debugEntryCatalog.status !== 'ready') {
        return debugEntryCatalog.message;
    }

    if (debugEntryCatalog.duplicateDebugEntryNames.length > 0) {
        return `Visible VS Code debug entry names are not unique: ${debugEntryCatalog.duplicateDebugEntryNames.join(', ')}.`;
    }

    if (debugEntryCatalog.debugEntries.length === 0) {
        return 'No visible VS Code debug entries are available in workspace launch settings.';
    }

    return `Found ${debugEntryCatalog.debugEntries.length} visible VS Code debug ${debugEntryCatalog.debugEntries.length === 1 ? 'entry' : 'entries'} in workspace launch settings.`;
}

function getVisibleDebugConfigurationDocument(debugConfigurationName) {
    const workspaceFolder = getPrimaryWorkspaceFolder();

    if (!workspaceFolder) {
        return undefined;
    }

    const launchConfiguration = vscode.workspace.getConfiguration('launch', workspaceFolder.uri);
    const configuredDebugConfigurations = launchConfiguration.get('configurations', []);
    const configurationDocuments = Array.isArray(configuredDebugConfigurations)
        ? configuredDebugConfigurations
        : [];
    const normalizedDebugConfigurationName = normalizeDebugConfigurationName(debugConfigurationName);

    const matchingConfigurationDocument = configurationDocuments.find((debugEntryDocument) => {
        if (!debugEntryDocument || typeof debugEntryDocument !== 'object' || Array.isArray(debugEntryDocument)) {
            return false;
        }

        return !isDebugEntryHidden(debugEntryDocument)
            && normalizeDebugConfigurationName(debugEntryDocument.name) === normalizedDebugConfigurationName;
    });

    return matchingConfigurationDocument && typeof matchingConfigurationDocument === 'object' && !Array.isArray(matchingConfigurationDocument)
        ? matchingConfigurationDocument
        : undefined;
}

function cloneDebugConfigurationDocument(debugConfigurationDocument) {
    if (!debugConfigurationDocument || typeof debugConfigurationDocument !== 'object' || Array.isArray(debugConfigurationDocument)) {
        return undefined;
    }

    return structuredClone(debugConfigurationDocument);
}

function createExactDebugEntryQuickPickItem(debugEntry) {
    return {
        label: debugEntry.debugConfigurationName,
        description: debugEntry.debugEntryKindLabel,
        detail: debugEntry.detail,
        debugConfigurationName: debugEntry.debugConfigurationName,
    };
}

async function executeExactDebugLaunchCommand(outputChannel, commandIdentifier, requestedDebugConfigurationName) {
    const debugEntryCatalog = await getVisibleDebugEntries(outputChannel);

    if (debugEntryCatalog.status !== 'ready') {
        return createFullStackLaunchResult(
            commandIdentifier,
            '',
            false,
            debugEntryCatalog.message,
            'debug-entry-catalog-unavailable');
    }

    if (debugEntryCatalog.duplicateDebugEntryNames.length > 0) {
        const message = `Cannot start an exact visible debug entry because multiple entries share the same name: ${debugEntryCatalog.duplicateDebugEntryNames.join(', ')}.`;
        outputChannel.appendLine(message);
        vscode.window.showErrorMessage(message);
        return createFullStackLaunchResult(
            commandIdentifier,
            '',
            false,
            message,
            'duplicate-debug-entry-names');
    }

    let debugConfigurationName = normalizeDebugConfigurationName(requestedDebugConfigurationName);

    if (debugConfigurationName.length === 0) {
        if (debugEntryCatalog.debugEntries.length === 0) {
            const message = 'No visible VS Code debug entries are available in workspace launch settings.';
            outputChannel.appendLine(message);
            vscode.window.showInformationMessage(message);
            return createFullStackLaunchResult(
                commandIdentifier,
                '',
                false,
                message,
                'no-visible-debug-entries');
        }

        const selectedDebugEntry = await vscode.window.showQuickPick(
            debugEntryCatalog.debugEntries.map(createExactDebugEntryQuickPickItem),
            {
                title: 'Start Exact Debug Entry',
                placeHolder: 'Choose a visible VS Code debug entry to start exactly as if selected from Run and Debug.',
                ignoreFocusOut: true,
                matchOnDescription: true,
                matchOnDetail: true,
            });

        if (!selectedDebugEntry) {
            const message = 'No exact debug entry selected.';
            outputChannel.appendLine(message);
            return createFullStackLaunchResult(
                commandIdentifier,
                '',
                false,
                message,
                'no-debug-entry-selected');
        }

        debugConfigurationName = selectedDebugEntry.debugConfigurationName;
    }

    const matchingDebugEntry = debugEntryCatalog.debugEntries.find((debugEntry) =>
        debugEntry.debugConfigurationName === debugConfigurationName);

    if (!matchingDebugEntry) {
        const message = `No exact visible debug entry named '${debugConfigurationName}' was found in workspace launch settings.`;
        outputChannel.appendLine(message);
        vscode.window.showErrorMessage(message);
        return createFullStackLaunchResult(
            commandIdentifier,
            debugConfigurationName,
            false,
            message,
            'debug-entry-not-found');
    }

    return await startNamedDebugConfiguration(outputChannel, commandIdentifier, debugConfigurationName);
}

function normalizeSearchText(value) {
    return typeof value === 'string'
        ? value.trim().replace(/\/+$/, '').toLowerCase()
        : '';
}

function getTrackedFullStackAddresses(fullStackRuntimeStateDocument) {
    const dashboardAddress = typeof fullStackRuntimeStateDocument?.dashboardAddress === 'string'
        ? fullStackRuntimeStateDocument.dashboardAddress
        : defaultDashboardAddress;
    const webApplicationAddress = typeof fullStackRuntimeStateDocument?.webApplicationAddress === 'string'
        ? fullStackRuntimeStateDocument.webApplicationAddress
        : defaultWebApplicationAddress;
    const webHealthAddress = typeof fullStackRuntimeStateDocument?.webHealthAddress === 'string'
        ? fullStackRuntimeStateDocument.webHealthAddress
        : `${webApplicationAddress}/health`;

    return {
        dashboardAddress,
        webApplicationAddress,
        webHealthAddress,
    };
}

const maximumEndpointTextBytes = 1024 * 1024;

// Endpoint addresses come from a workspace file (.vscode/.runtime-state/
// full-stack.json), so treat them as untrusted input: only http(s) URLs
// without credentials, and never link-local/cloud-metadata destinations —
// a crafted runtime-state file must not turn a status check into an SSRF
// probe against internal services.
//
// Policy: IP-literal hosts are denied in link-local (169.254.0.0/16,
// fe80::/10), CGNAT (100.64.0.0/10, includes Alibaba IMDS 100.100.100.200),
// unspecified/multicast/reserved/benchmarking/documentation ranges, and the
// well-known cloud-metadata addresses (169.254.169.254, fd00:ec2::254).
// Loopback and RFC1918/docker-gateway addresses stay allowed because the
// tracked full-stack endpoints legitimately live there in a dev container.
// Non-literal hostnames are denied only for known metadata names here and
// additionally DNS-checked in probeEndpointReadiness/fetchEndpointText
// (all resolved addresses must pass the same IP policy); a residual DNS
// TOCTOU remains because http.request re-resolves the name.
const deniedMetadataHostnames = new Set([
    'metadata.google.internal',
    'metadata',
    'instance-data',
]);

function parseIpv4Address(hostname) {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);

    if (!match) {
        return null;
    }

    const octets = match.slice(1).map((part) => Number.parseInt(part, 10));
    return octets.every((octet) => octet >= 0 && octet <= 255) ? octets : null;
}

function isDeniedIpv4Address([firstOctet, secondOctet]) {
    return firstOctet === 0 // 0.0.0.0/8 "this host"
        || firstOctet === 169 && secondOctet === 254 // 169.254.0.0/16 link-local (incl. cloud IMDS)
        || firstOctet === 100 && secondOctet >= 64 && secondOctet <= 127 // 100.64.0.0/10 CGNAT
        || firstOctet === 192 && secondOctet === 0 // 192.0.0.0/24 incl. NAT64 well-known
        || firstOctet === 198 && (secondOctet === 18 || secondOctet === 19) // 198.18.0.0/15 benchmarking
        || firstOctet >= 224; // multicast (224/4) and reserved (240/4, incl. 255.255.255.255)
}

function parseIpv6Groups(hostname) {
    const withoutZone = hostname.split('%')[0];
    const compressionIndex = withoutZone.indexOf('::');

    if (compressionIndex < 0 && (withoutZone.match(/:/g) ?? []).length !== 7) {
        return null;
    }

    const expandSide = (side) => {
        if (side.length === 0) {
            return [];
        }

        const groups = [];

        for (const part of side.split(':')) {
            if (part.includes('.')) {
                const ipv4Octets = parseIpv4Address(part);

                if (!ipv4Octets) {
                    return null;
                }

                groups.push((ipv4Octets[0] << 8) | ipv4Octets[1], (ipv4Octets[2] << 8) | ipv4Octets[3]);
            } else if (/^[0-9a-f]{1,4}$/.test(part)) {
                groups.push(Number.parseInt(part, 16));
            } else {
                return null;
            }
        }

        return groups;
    };

    const leftGroups = expandSide(compressionIndex >= 0 ? withoutZone.slice(0, compressionIndex) : withoutZone);

    if (leftGroups === null) {
        return null;
    }

    if (compressionIndex < 0) {
        return leftGroups.length === 8 ? leftGroups : null;
    }

    const rightGroups = expandSide(withoutZone.slice(compressionIndex + 2));

    if (rightGroups === null || leftGroups.length + rightGroups.length > 7) {
        return null;
    }

    return [
        ...leftGroups,
        ...new Array(8 - leftGroups.length - rightGroups.length).fill(0),
        ...rightGroups,
    ];
}

function ipv4OctetsFromIpv6Groups(groups) {
    return [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
}

function isDeniedIpv6Address(groups) {
    const isIpv4Mapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
    const isNat64WellKnown = groups[0] === 0x64 && groups[1] === 0xff9b
        && groups.slice(2, 6).every((group) => group === 0);

    if (isIpv4Mapped || isNat64WellKnown) {
        return isDeniedIpv4Address(ipv4OctetsFromIpv6Groups(groups));
    }

    const isAwsIpv6Metadata = groups[0] === 0xfd00 && groups[1] === 0xec2
        && groups.slice(2, 7).every((group) => group === 0) && groups[7] === 0x254;
    const isDocumentation = groups[0] === 0x2001 && groups[1] === 0xdb8;

    return groups.every((group) => group === 0) // :: unspecified
        || (groups[0] & 0xffc0) === 0xfe80 // fe80::/10 link-local
        || (groups[0] & 0xff00) === 0xff00 // ff00::/8 multicast
        || isAwsIpv6Metadata
        || isDocumentation;
}

function isDeniedIpLiteralHostname(hostname) {
    const ipv4Octets = parseIpv4Address(hostname);

    if (ipv4Octets) {
        return isDeniedIpv4Address(ipv4Octets);
    }

    if (!hostname.includes(':')) {
        return false;
    }

    const ipv6Groups = parseIpv6Groups(hostname.replace(/^\[|\]$/g, ''));
    return ipv6Groups === null || isDeniedIpv6Address(ipv6Groups);
}

function isEndpointProbeAllowed(endpointAddress) {
    if (typeof endpointAddress !== 'string' || endpointAddress.trim().length === 0) {
        return false;
    }

    try {
        const endpointUrl = new URL(endpointAddress);

        if (endpointUrl.protocol !== 'http:' && endpointUrl.protocol !== 'https:') {
            return false;
        }

        if (endpointUrl.username.length > 0 || endpointUrl.password.length > 0) {
            return false;
        }

        const hostname = endpointUrl.hostname.toLowerCase().replace(/^\[|\]$/g, '');

        if (hostname.length === 0
            || deniedMetadataHostnames.has(hostname)
            || isDeniedIpLiteralHostname(hostname)) {
            return false;
        }

        return true;
    } catch {
        return false;
    }
}

// DNS names resolve at connect time, so a name that resolves into a denied
// range (rebinding/internal name) must not be probed. Bounded lookup; on any
// failure the probe fails closed (the subsequent connect would fail anyway
// for unresolvable names, except /etc/hosts entries which lookup honours).
async function isEndpointDnsResolutionAllowed(endpointAddress) {
    let hostname;

    try {
        hostname = new URL(endpointAddress).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    } catch {
        return false;
    }

    if (parseIpv4Address(hostname) || hostname.includes(':')) {
        return !isDeniedIpLiteralHostname(hostname);
    }

    try {
        const lookupPromise = dnsPromises.lookup(hostname, { all: true, verbatim: true });
        const timeoutPromise = new Promise((resolve) => {
            setTimeout(() => resolve(null), endpointReadinessTimeoutMilliseconds);
        });
        const records = await Promise.race([lookupPromise, timeoutPromise]);

        return Array.isArray(records) && records.length > 0
            && records.every((record) => !isDeniedIpLiteralHostname(record.address.toLowerCase()));
    } catch {
        return false;
    }
}

async function probeEndpointReadiness(endpointAddress) {
    if (!isEndpointProbeAllowed(endpointAddress)) {
        return false;
    }

    if (!await isEndpointDnsResolutionAllowed(endpointAddress)) {
        return false;
    }

    return new Promise((resolve) => {
        let readinessWasResolved = false;

        const resolveReadiness = (isReady) => {
            if (readinessWasResolved) {
                return;
            }

            readinessWasResolved = true;
            resolve(isReady);
        };

        try {
            const endpointUrl = new URL(endpointAddress);
            const transport = endpointUrl.protocol === 'https:' ? https : http;
            const request = transport.request(endpointUrl, { method: 'GET' }, (response) => {
                response.on('error', () => resolveReadiness(false));
                response.resume();
                const statusCode = response.statusCode ?? 500;
                resolveReadiness(statusCode >= 200 && statusCode < 400);
            });

            request.setTimeout(endpointReadinessTimeoutMilliseconds, () => {
                request.destroy(new Error(`Timed out while probing ${endpointAddress}.`));
            });

            request.on('error', () => {
                resolveReadiness(false);
            });

            request.end();
        } catch {
            resolveReadiness(false);
        }
    });
}

async function probeWebRuntimeReadiness(webApplicationAddress) {
    if (typeof webApplicationAddress !== 'string' || webApplicationAddress.trim().length === 0) {
        return false;
    }

    const normalizedWebApplicationAddress = webApplicationAddress.replace(/\/+$/, '');
    const landingPageDocument = await fetchEndpointText(`${normalizedWebApplicationAddress}/`);
    if (landingPageDocument === null) {
        return false;
    }

    const runtimeAssetMatch = landingPageDocument.match(/_framework\/dotnet\.[^" ]+\.js/);
    const runtimeAssetRelativePath = runtimeAssetMatch?.[0] ?? '_framework/dotnet.js';
    return await probeEndpointReadiness(`${normalizedWebApplicationAddress}/${runtimeAssetRelativePath}`);
}

async function fetchEndpointText(endpointAddress) {
    if (!isEndpointProbeAllowed(endpointAddress)) {
        return null;
    }

    if (!await isEndpointDnsResolutionAllowed(endpointAddress)) {
        return null;
    }

    return new Promise((resolve) => {
        let readinessWasResolved = false;

        const resolveText = (text) => {
            if (readinessWasResolved) {
                return;
            }

            readinessWasResolved = true;
            resolve(text);
        };

        try {
            const endpointUrl = new URL(endpointAddress);
            const transport = endpointUrl.protocol === 'https:' ? https : http;
            const request = transport.request(endpointUrl, { method: 'GET' }, (response) => {
                response.on('error', () => resolveText(null));
                const statusCode = response.statusCode ?? 500;
                if (statusCode < 200 || statusCode >= 400) {
                    response.resume();
                    resolveText(null);
                    return;
                }

                let responseText = '';
                response.setEncoding('utf8');
                response.on('data', chunk => {
                    // Bound memory: only the first maximumEndpointTextBytes
                    // are needed to look for the runtime asset marker.
                    if (responseText.length < maximumEndpointTextBytes) {
                        responseText += chunk.slice(0, maximumEndpointTextBytes - responseText.length);
                    }
                });
                response.on('end', () => {
                    resolveText(responseText);
                });
            });

            request.setTimeout(endpointReadinessTimeoutMilliseconds, () => {
                request.destroy(new Error(`Timed out while probing ${endpointAddress}.`));
            });

            request.on('error', () => {
                resolveText(null);
            });

            request.end();
        } catch {
            resolveText(null);
        }
    });
}

async function getFullStackReadinessStatus(fullStackRuntimeStateDocument) {
    const trackedFullStackAddresses = getTrackedFullStackAddresses(fullStackRuntimeStateDocument);

    // Do not issue network probes for untrusted workspaces: the addresses
    // come from a workspace file and must not be acted on before trust.
    if (!vscode.workspace.isTrusted) {
        return {
            ...trackedFullStackAddresses,
            dashboardIsReady: false,
            webHealthIsReady: false,
            webRuntimeIsReady: false,
            webIsReady: false,
            fullStackIsReady: false,
        };
    }

    const dashboardIsReady = await probeEndpointReadiness(trackedFullStackAddresses.dashboardAddress);
    const webHealthIsReady = await probeEndpointReadiness(trackedFullStackAddresses.webHealthAddress);
    const webRuntimeIsReady = await probeWebRuntimeReadiness(trackedFullStackAddresses.webApplicationAddress);
    const webIsReady = webHealthIsReady && webRuntimeIsReady;

    return {
        ...trackedFullStackAddresses,
        dashboardIsReady,
        webHealthIsReady,
        webRuntimeIsReady,
        webIsReady,
        fullStackIsReady: dashboardIsReady && webIsReady,
    };
}

async function deleteStaleFullStackRuntimeState(workspaceRootPath, outputChannel) {
    const runtimeStateDirectoryPath = path.join(workspaceRootPath, runtimeStateDirectoryRelativePath);
    const fullStackRuntimeStateFilePath = path.join(runtimeStateDirectoryPath, fullStackRuntimeStateFileName);

    try {
        await fs.unlink(fullStackRuntimeStateFilePath);
        outputChannel.appendLine(`Deleted stale full-stack runtime state at ${fullStackRuntimeStateFilePath}.`);
    } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
            return;
        }

        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine(`Failed to delete stale full-stack runtime state: ${message}`);
    }
}

function getTargetTokens(targetAddress) {
    const normalizedTargetAddress = normalizeSearchText(targetAddress);
    const targetTokens = new Set();

    if (normalizedTargetAddress.length > 0) {
        targetTokens.add(normalizedTargetAddress);
        targetTokens.add(`${normalizedTargetAddress}/`);
        targetTokens.add(encodeURIComponent(normalizedTargetAddress));
    }

    try {
        const parsedTargetAddress = new URL(targetAddress);
        const normalizedOrigin = normalizeSearchText(parsedTargetAddress.origin);
        const normalizedHost = normalizeSearchText(parsedTargetAddress.host);

        if (normalizedOrigin.length > 0) {
            targetTokens.add(normalizedOrigin);
            targetTokens.add(encodeURIComponent(normalizedOrigin));
        }

        if (normalizedHost.length > 0) {
            targetTokens.add(normalizedHost);
        }
    } catch {
        // Ignore invalid URLs and fall back to the normalized raw address.
    }

    return [...targetTokens].filter((targetToken) => targetToken.length > 0);
}

function getTabInputSnapshot(tabInput) {
    if (tabInput instanceof vscode.TabInputText) {
        return {
            inputKind: 'text',
            uri: tabInput.uri.toString(),
            viewType: undefined,
        };
    }

    if (tabInput instanceof vscode.TabInputTextDiff) {
        return {
            inputKind: 'textDiff',
            uri: tabInput.modified.toString(),
            viewType: undefined,
        };
    }

    if (tabInput instanceof vscode.TabInputCustom) {
        return {
            inputKind: 'custom',
            uri: tabInput.uri.toString(),
            viewType: tabInput.viewType,
        };
    }

    if (tabInput instanceof vscode.TabInputWebview) {
        return {
            inputKind: 'webview',
            uri: undefined,
            viewType: tabInput.viewType,
        };
    }

    if (tabInput instanceof vscode.TabInputNotebook) {
        return {
            inputKind: 'notebook',
            uri: tabInput.uri.toString(),
            viewType: tabInput.notebookType,
        };
    }

    if (tabInput instanceof vscode.TabInputNotebookDiff) {
        return {
            inputKind: 'notebookDiff',
            uri: tabInput.modified.toString(),
            viewType: tabInput.notebookType,
        };
    }

    if (tabInput instanceof vscode.TabInputTerminal) {
        return {
            inputKind: 'terminal',
            uri: undefined,
            viewType: undefined,
        };
    }

    return {
        inputKind: 'unknown',
        uri: undefined,
        viewType: undefined,
    };
}

function getMatchableValues(tabSnapshot) {
    const matchableValues = [];

    if (typeof tabSnapshot.label === 'string') {
        matchableValues.push(tabSnapshot.label);
    }

    if (typeof tabSnapshot.uri === 'string') {
        matchableValues.push(tabSnapshot.uri);

        try {
            const parsedUri = vscode.Uri.parse(tabSnapshot.uri, true);
            matchableValues.push(parsedUri.path, parsedUri.query, parsedUri.fragment);
        } catch {
            // Ignore URI parsing problems and fall back to the raw string.
        }
    }

    if (typeof tabSnapshot.viewType === 'string') {
        matchableValues.push(tabSnapshot.viewType);
    }

    return matchableValues
        .map((value) => normalizeSearchText(value))
        .filter((value) => value.length > 0);
}

function tabSnapshotMatchesKnownWorkspaceBrowserLabel(tabSnapshot, targetKind) {
    const normalizedLabel = normalizeSearchText(tabSnapshot.label);

    if (targetKind === 'dashboard') {
        return normalizedLabel === 'workspace resources';
    }

    if (targetKind === 'web') {
        return normalizedLabel === 'workspace'
            || normalizedLabel.endsWith('- workspace')
            || normalizedLabel.endsWith('— workspace');
    }

    return false;
}

function isPotentialIntegratedBrowserTab(tabSnapshot) {
    const matchableValues = getMatchableValues(tabSnapshot);

    if (['custom', 'webview'].includes(tabSnapshot.inputKind)) {
        return true;
    }

    // VS Code can surface editor-browser tabs as an unknown tab input, so fall
    // back to the stable Workspace labels used by the dashboard and web pages.
    if (tabSnapshot.inputKind === 'unknown') {
        return tabSnapshotMatchesKnownWorkspaceBrowserLabel(tabSnapshot, 'dashboard')
            || tabSnapshotMatchesKnownWorkspaceBrowserLabel(tabSnapshot, 'web');
    }

    return matchableValues.some((value) =>
        value.includes('browser')
        || value.includes('simplebrowser')
        || value.includes('localhost:15077')
        || value.includes('localhost:5258'));
}

function isClosableIntegratedBrowserTab(tabSnapshot) {
    return ['custom', 'webview', 'unknown'].includes(tabSnapshot.inputKind)
        && isPotentialIntegratedBrowserTab(tabSnapshot);
}

function tabSnapshotMatchesTargetAddress(tabSnapshot, targetAddress) {
    const targetTokens = getTargetTokens(targetAddress);
    const matchableValues = getMatchableValues(tabSnapshot);

    return matchableValues.some((value) => targetTokens.some((targetToken) => value.includes(targetToken)));
}

function tabSnapshotMatchesLabelFallback(tabSnapshot, targetKind) {
    if (tabSnapshot.inputKind !== 'unknown' && !isPotentialIntegratedBrowserTab(tabSnapshot)) {
        return false;
    }

    return tabSnapshotMatchesKnownWorkspaceBrowserLabel(tabSnapshot, targetKind);
}

async function getTrackedBrowserTargets(workspaceRootPath) {
    try {
        const fullStackRuntimeStateDocument = await readFullStackRuntimeState(workspaceRootPath);
        const trackedFullStackAddresses = getTrackedFullStackAddresses(fullStackRuntimeStateDocument);

        return {
            dashboardAddress: trackedFullStackAddresses.dashboardAddress,
            webApplicationAddress: trackedFullStackAddresses.webApplicationAddress,
        };
    } catch {
        return {
            dashboardAddress: defaultDashboardAddress,
            webApplicationAddress: defaultWebApplicationAddress,
        };
    }
}

async function readFullStackRuntimeState(workspaceRootPath) {
    const runtimeStateDirectoryPath = path.join(workspaceRootPath, runtimeStateDirectoryRelativePath);
    const fullStackRuntimeStateFilePath = path.join(runtimeStateDirectoryPath, fullStackRuntimeStateFileName);

    try {
        return JSON.parse(await fs.readFile(fullStackRuntimeStateFilePath, 'utf8'));
    } catch {
        return undefined;
    }
}

function getCurrentTabSnapshots(trackedBrowserTargets) {
    return getCurrentBrowserTabRecords(trackedBrowserTargets).map((tabRecord) => tabRecord.snapshot);
}

function getCurrentBrowserTabRecords(trackedBrowserTargets) {
    return vscode.window.tabGroups.all.flatMap((tabGroup) =>
        tabGroup.tabs.map((tab) => {
            const tabInputSnapshot = getTabInputSnapshot(tab.input);
            const tabSnapshot = {
                label: tab.label,
                inputKind: tabInputSnapshot.inputKind,
                uri: tabInputSnapshot.uri,
                viewType: tabInputSnapshot.viewType,
                isActive: tab.isActive,
                isDirty: tab.isDirty,
                isPinned: tab.isPinned,
                isPreview: tab.isPreview,
                groupViewColumn: tabGroup.viewColumn ?? null,
                isGroupActive: tabGroup.isActive,
            };

            const matchesDashboardTarget = tabSnapshotMatchesTargetAddress(tabSnapshot, trackedBrowserTargets.dashboardAddress)
                || tabSnapshotMatchesLabelFallback(tabSnapshot, 'dashboard');
            const matchesWebTarget = !matchesDashboardTarget && (
                tabSnapshotMatchesTargetAddress(tabSnapshot, trackedBrowserTargets.webApplicationAddress)
                || tabSnapshotMatchesLabelFallback(tabSnapshot, 'web'));

            return {
                tab,
                snapshot: {
                    ...tabSnapshot,
                    matchesDashboardTarget,
                    matchesWebTarget,
                },
            };
        }));
}

async function createBrowserTabStateDocument(workspaceRootPath, reason) {
    const trackedBrowserTargets = await getTrackedBrowserTargets(workspaceRootPath);
    const tabSnapshots = getCurrentTabSnapshots(trackedBrowserTargets);
    // Privacy: only persist tabs that match the tracked dashboard/web
    // targets. Recording every open editor tab (paths and titles) in a
    // workspace file would leak unrelated file names if the runtime-state
    // folder is ever committed or shared.
    const trackedTabSnapshots = tabSnapshots.filter((tabSnapshot) =>
        tabSnapshot.matchesDashboardTarget || tabSnapshot.matchesWebTarget);

    return {
        status: 'ready',
        source: browserTabStateWriterSource,
        reason,
        dashboardAddress: trackedBrowserTargets.dashboardAddress,
        webApplicationAddress: trackedBrowserTargets.webApplicationAddress,
        writtenAtUtc: new Date().toISOString(),
        dashboardTabIsOpen: tabSnapshots.some((tabSnapshot) => tabSnapshot.matchesDashboardTarget),
        webTabIsOpen: tabSnapshots.some((tabSnapshot) => tabSnapshot.matchesWebTarget),
        tabs: trackedTabSnapshots,
    };
}

async function writeBrowserTabStateSnapshot(outputChannel, reason) {
    const workspaceRootPath = getWorkspaceRootPath();

    if (!workspaceRootPath) {
        outputChannel.appendLine('Skipping browser tab discovery because no file-backed workspace folder is available.');
        return;
    }

    const runtimeStateDirectoryPath = path.join(workspaceRootPath, runtimeStateDirectoryRelativePath);
    const browserTabStateFilePath = path.join(runtimeStateDirectoryPath, browserTabStateFileName);
    const browserTabStateDocument = await createBrowserTabStateDocument(workspaceRootPath, reason);

    await fs.mkdir(runtimeStateDirectoryPath, { recursive: true });
    await fs.writeFile(browserTabStateFilePath, `${JSON.stringify(browserTabStateDocument, null, 2)}\n`, 'utf8');

    outputChannel.appendLine(`Wrote browser tab state to ${browserTabStateFilePath} (${reason}).`);
}

function createLanguageModelJsonResult(summaryText, structuredValue) {
    return new vscode.LanguageModelToolResult([
        new vscode.LanguageModelTextPart(summaryText),
        vscode.LanguageModelDataPart.json(structuredValue),
    ]);
}

function getRuntimeStatePaths(workspaceRootPath) {
    const runtimeStateDirectoryPath = path.join(workspaceRootPath, runtimeStateDirectoryRelativePath);

    return {
        runtimeStateDirectoryPath,
        fullStackRuntimeStateFilePath: path.join(runtimeStateDirectoryPath, fullStackRuntimeStateFileName),
        browserTabStateFilePath: path.join(runtimeStateDirectoryPath, browserTabStateFileName),
        androidAdbBridgeRuntimeStateFilePath: path.join(runtimeStateDirectoryPath, androidAdbBridgeRuntimeStateFileName),
        androidLogcatRuntimeStateFilePath: path.join(runtimeStateDirectoryPath, androidLogcatRuntimeStateFileName),
    };
}

async function getFileModificationTimeMilliseconds(filePath) {
    try {
        const fileStats = await fs.stat(filePath);
        return typeof fileStats.mtimeMs === 'number' && Number.isFinite(fileStats.mtimeMs)
            ? fileStats.mtimeMs
            : undefined;
    } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
            return undefined;
        }

        throw error;
    }
}

async function writeAndroidAdbBridgeRuntimeState(workspaceRootPath, reachableBridgeHost, outputChannel) {
    const runtimeStatePaths = getRuntimeStatePaths(workspaceRootPath);
    const runtimeStateDocument = {
        mode: 'host-adb-server',
        adbServerAddress: reachableBridgeHost,
        adbServerPort: androidAdbBridgePort,
        writtenAtUtc: new Date().toISOString(),
        source: browserTabStateWriterSource,
    };

    await fs.mkdir(runtimeStatePaths.runtimeStateDirectoryPath, { recursive: true });
    await fs.writeFile(
        runtimeStatePaths.androidAdbBridgeRuntimeStateFilePath,
        `${JSON.stringify(runtimeStateDocument, null, 2)}\n`,
        'utf8',
    );

    outputChannel.appendLine(`Wrote Android adb bridge runtime state to ${runtimeStatePaths.androidAdbBridgeRuntimeStateFilePath}.`);
}

async function deleteAndroidAdbBridgeRuntimeState(workspaceRootPath, outputChannel) {
    const runtimeStatePaths = getRuntimeStatePaths(workspaceRootPath);

    try {
        await fs.unlink(runtimeStatePaths.androidAdbBridgeRuntimeStateFilePath);
        outputChannel.appendLine(`Deleted stale Android adb bridge runtime state at ${runtimeStatePaths.androidAdbBridgeRuntimeStateFilePath}.`);
    } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
            return;
        }

        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine(`Failed to delete Android adb bridge runtime state: ${message}`);
    }
}

// Deletes the recorded bridge state only when its contents are byte-for-
// byte what this preflight read before probing it: a concurrent ensure
// run that rewrote the file after a successful bridge probe must never
// have its fresh handoff deleted by this preflight's failure path.
async function deleteAndroidAdbBridgeRuntimeStateIfUnchanged(workspaceRootPath, expectedRawContents, outputChannel) {
    const runtimeStatePaths = getRuntimeStatePaths(workspaceRootPath);

    try {
        const currentRawContents = await fs.readFile(runtimeStatePaths.androidAdbBridgeRuntimeStateFilePath, 'utf8');

        if (currentRawContents !== expectedRawContents) {
            outputChannel.appendLine('Recorded Android adb bridge runtime state changed since this preflight read it; leaving the newer recorded state in place.');
            return;
        }
    } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
            return;
        }

        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine(`Could not re-read recorded Android adb bridge runtime state before deleting it: ${message}`);
        return;
    }

    await deleteAndroidAdbBridgeRuntimeState(workspaceRootPath, outputChannel);
}

function createFullStackLaunchResult(commandIdentifier, debugConfigurationName, launchWasStarted, message, failureReason) {
    return {
        commandIdentifier,
        debugConfigurationName,
        launchWasStarted,
        message,
        failureReason: failureReason ?? null,
    };
}

function getMissingIntegratedBrowserLaunchConfigurationNames(browserTabStateDocument) {
    const missingLaunchConfigurationNames = [];

    if (!browserTabStateDocument.dashboardTabIsOpen) {
        missingLaunchConfigurationNames.push(integratedDashboardLaunchConfigurationName);
    }

    if (!browserTabStateDocument.webTabIsOpen) {
        missingLaunchConfigurationNames.push(integratedWebLaunchConfigurationName);
    }

    return missingLaunchConfigurationNames;
}

function getDebugConfigurationNameForFullStackToolName(toolName) {
    if (toolName === startWorkspaceFullStackReusingBrowserTabsToolName) {
        return fullStackReuseLaunchConfigurationName;
    }

    if (toolName === openWorkspaceFullStackBrowserTabsToolName) {
        return openExistingStackLaunchConfigurationName;
    }

    return fullStackLaunchConfigurationName;
}

async function openMissingIntegratedBrowserTabs(outputChannel, commandIdentifier, browserTabStateDocument) {
    const missingLaunchConfigurationNames = getMissingIntegratedBrowserLaunchConfigurationNames(browserTabStateDocument);

    if (missingLaunchConfigurationNames.length === 0) {
        const message = 'No new full-stack launch is needed because the existing full stack is already healthy and the integrated browser tabs are already open.';
        outputChannel.appendLine(message);

        return createFullStackLaunchResult(
            commandIdentifier,
            openExistingStackLaunchConfigurationName,
            false,
            message,
            null);
    }

    outputChannel.appendLine(`No new full-stack launch is needed because the existing full stack is already healthy. Opening missing integrated browser tabs: ${missingLaunchConfigurationNames.join(', ')}.`);

    for (const launchConfigurationName of missingLaunchConfigurationNames) {
        const browserLaunchResult = await startNamedDebugConfiguration(outputChannel, commandIdentifier, launchConfigurationName);

        if (!browserLaunchResult.launchWasStarted) {
            return browserLaunchResult;
        }
    }

    const message = `No new full-stack launch is needed because the existing full stack is already healthy. Opened missing integrated browser tabs: ${missingLaunchConfigurationNames.join(', ')}.`;

    return createFullStackLaunchResult(
        commandIdentifier,
        openExistingStackLaunchConfigurationName,
        false,
        message,
        null);
}

async function executeSmartFullStackCommand(outputChannel, commandIdentifier, requestedLaunchConfigurationName) {
    const fullStackToolStatus = await getFullStackToolStatus(outputChannel, commandIdentifier);

    if (fullStackToolStatus.status !== 'ready' || !fullStackToolStatus.workspaceRootPath) {
        return createFullStackLaunchResult(
            commandIdentifier,
            requestedLaunchConfigurationName,
            false,
            fullStackToolStatus.message,
            'full-stack-status-unavailable');
    }

    if (fullStackToolStatus.readiness.fullStackIsReady) {
        return await openMissingIntegratedBrowserTabs(
            outputChannel,
            commandIdentifier,
            fullStackToolStatus.browserTabState,
        );
    }

    if (commandIdentifier === openExistingFullStackCommandId) {
        const message = 'The existing full stack is not healthy, so the integrated browser tabs cannot be reopened without launching the full stack again.';
        outputChannel.appendLine(message);
        vscode.window.showWarningMessage(message);

        return createFullStackLaunchResult(
            commandIdentifier,
            requestedLaunchConfigurationName,
            false,
            message,
            'full-stack-not-ready');
    }

    if (fullStackToolStatus.runtimeState?.status === fullStackRunningStatus) {
        await deleteStaleFullStackRuntimeState(fullStackToolStatus.workspaceRootPath, outputChannel);
    }

    let routedToolName = fullStackToolStatus.recommendedToolName;

    if (!routedToolName) {
        routedToolName = commandIdentifier === startFullStackReusingBrowserTabsCommandId
            ? startWorkspaceFullStackReusingBrowserTabsToolName
            : startWorkspaceFullStackToolName;
    }

    if (commandIdentifier === startFullStackReusingBrowserTabsCommandId
        && routedToolName === startWorkspaceFullStackToolName) {
        outputChannel.appendLine('No integrated browser tabs are currently open, so the standard full-stack launch will be used instead of the browser-tab reuse flow.');
    }

    const launchConfigurationName = getDebugConfigurationNameForFullStackToolName(routedToolName);
    return await startNamedDebugConfiguration(outputChannel, commandIdentifier, launchConfigurationName);
}

function getRecommendedFullStackToolName(fullStackReadinessStatus, browserTabStateDocument) {
    if (fullStackReadinessStatus.fullStackIsReady) {
        if (!browserTabStateDocument.dashboardTabIsOpen || !browserTabStateDocument.webTabIsOpen) {
            return openWorkspaceFullStackBrowserTabsToolName;
        }

        return null;
    }

    if (browserTabStateDocument.dashboardTabIsOpen || browserTabStateDocument.webTabIsOpen) {
        return startWorkspaceFullStackReusingBrowserTabsToolName;
    }

    return startWorkspaceFullStackToolName;
}

function buildFullStackStatusSummary(fullStackToolStatus) {
    if (fullStackToolStatus.status !== 'ready') {
        return fullStackToolStatus.message;
    }

    const browserTabStateDocument = fullStackToolStatus.browserTabState;

    if (fullStackToolStatus.readiness.fullStackIsReady) {
        if (browserTabStateDocument.dashboardTabIsOpen && browserTabStateDocument.webTabIsOpen) {
            return 'The Workspace full stack is healthy and both integrated browser tabs are already open.';
        }

        return `The Workspace full stack is healthy, but one or more integrated browser tabs are missing. Use ${openWorkspaceFullStackBrowserTabsToolName} to open the existing tabs without starting a new full-stack launch.`;
    }

    if (fullStackToolStatus.recommendedToolName === startWorkspaceFullStackReusingBrowserTabsToolName) {
        return `The Workspace full stack is not currently healthy. Matching integrated browser tabs are already open, so ${startWorkspaceFullStackReusingBrowserTabsToolName} is the best launch path if you want to keep them.`;
    }

    return `The Workspace full stack is not currently healthy. Use ${startWorkspaceFullStackToolName} to launch the standard full-stack flow.`;
}

async function getFullStackToolStatus(outputChannel, toolName) {
    const workspaceRootPath = getWorkspaceRootPath();

    if (!workspaceRootPath) {
        const message = 'Unable to inspect full-stack status because no file-backed workspace folder is available.';
        outputChannel.appendLine(message);

        return {
            kind: 'full-stack-status',
            toolName,
            status: 'unavailable',
            message,
            workspaceRootPath: null,
            runtimeStatePaths: null,
            runtimeState: null,
            readiness: null,
            browserTabState: null,
            recommendedToolName: startWorkspaceFullStackToolName,
            availableToolNames: [
                startWorkspaceFullStackToolName,
                startWorkspaceFullStackReusingBrowserTabsToolName,
                openWorkspaceFullStackBrowserTabsToolName,
            ],
        };
    }

    const runtimeStatePaths = getRuntimeStatePaths(workspaceRootPath);
    const fullStackRuntimeStateDocument = await readFullStackRuntimeState(workspaceRootPath);
    const fullStackReadinessStatus = await getFullStackReadinessStatus(fullStackRuntimeStateDocument);
    const browserTabStateDocument = await createBrowserTabStateDocument(workspaceRootPath, `language model tool (${toolName})`);
    const recommendedToolName = getRecommendedFullStackToolName(fullStackReadinessStatus, browserTabStateDocument);

    outputChannel.appendLine(`Collected full-stack status for language model tool '${toolName}'.`);

    return {
        kind: 'full-stack-status',
        toolName,
        status: 'ready',
        message: 'Collected full-stack readiness and browser-tab state.',
        workspaceRootPath,
        runtimeStatePaths,
        runtimeState: fullStackRuntimeStateDocument ?? null,
        readiness: fullStackReadinessStatus,
        browserTabState: browserTabStateDocument,
        recommendedToolName,
        availableToolNames: [
            startWorkspaceFullStackToolName,
            startWorkspaceFullStackReusingBrowserTabsToolName,
            openWorkspaceFullStackBrowserTabsToolName,
        ],
    };
}

function ensureTrustedWorkspace(outputChannel) {
    if (vscode.workspace.isTrusted) {
        return true;
    }

    const message = 'Trust the workspace before using Dev Container Workspace Control commands.';
    outputChannel.appendLine(message);
    vscode.window.showWarningMessage(message);
    return false;
}

async function startNamedDebugConfiguration(outputChannel, commandIdentifier, debugConfigurationName) {
    if (!ensureTrustedWorkspace(outputChannel)) {
        return createFullStackLaunchResult(
            commandIdentifier,
            debugConfigurationName,
            false,
            'Trust the workspace before using Dev Container Workspace Control commands.',
            'workspace-not-trusted');
    }

    const workspaceFolder = getPrimaryWorkspaceFolder();

    if (!workspaceFolder) {
        const message = `Unable to start '${debugConfigurationName}' because no workspace folder is open.`;
        outputChannel.appendLine(message);
        vscode.window.showErrorMessage(message);
        return createFullStackLaunchResult(
            commandIdentifier,
            debugConfigurationName,
            false,
            message,
            'workspace-folder-missing');
    }

    outputChannel.appendLine(`Starting debug configuration '${debugConfigurationName}' from command '${commandIdentifier}'.`);

    try {
        let started = await vscode.debug.startDebugging(workspaceFolder, debugConfigurationName);

        if (!started) {
            const debugConfigurationDocument = cloneDebugConfigurationDocument(
                getVisibleDebugConfigurationDocument(debugConfigurationName));

            if (debugConfigurationDocument) {
                outputChannel.appendLine(`Named debug start returned false for '${debugConfigurationName}'. Retrying with the resolved configuration document.`);
                started = await vscode.debug.startDebugging(workspaceFolder, debugConfigurationDocument);
            }
        }

        if (!started) {
            const message = `Failed to start debug configuration '${debugConfigurationName}'.`;
            outputChannel.appendLine(message);
            vscode.window.showErrorMessage(message);
            return createFullStackLaunchResult(
                commandIdentifier,
                debugConfigurationName,
                false,
                message,
                'debug-start-returned-false');
        }

        const message = `Started debug configuration '${debugConfigurationName}'.`;
        outputChannel.appendLine(message);
        return createFullStackLaunchResult(
            commandIdentifier,
            debugConfigurationName,
            true,
            message,
            null);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine(`Debug launch failed for '${debugConfigurationName}': ${message}`);
        vscode.window.showErrorMessage(`Debug launch failed for '${debugConfigurationName}': ${message}`);
        return createFullStackLaunchResult(
            commandIdentifier,
            debugConfigurationName,
            false,
            `Debug launch failed for '${debugConfigurationName}': ${message}`,
            'debug-start-threw');
    }
}

async function autoLaunchFullStackOnStartup(outputChannel, reason) {
    if (!isRunningInDevContainer()) {
        outputChannel.appendLine(`Skipping startup auto launch for '${reason}' because the workspace is not running in a dev container.`);
        return;
    }

    if (!shouldAutoLaunchFullStackOnStartup()) {
        outputChannel.appendLine(`Skipping startup auto launch for '${reason}' because ${autoLaunchFullStackOnStartupSettingName} is disabled.`);
        return;
    }

    const workspaceRootPath = getWorkspaceRootPath();

    if (!workspaceRootPath) {
        outputChannel.appendLine(`Skipping startup auto launch for '${reason}' because no file-backed workspace folder is available.`);
        return;
    }

    const fullStackRuntimeStateDocument = await readFullStackRuntimeState(workspaceRootPath);
    const browserTabStateDocument = await createBrowserTabStateDocument(workspaceRootPath, `startup auto launch (${reason})`);
    const fullStackReadinessStatus = await getFullStackReadinessStatus(fullStackRuntimeStateDocument);

    if (fullStackReadinessStatus.fullStackIsReady) {
        const launchConfigurationNames = [];

        if (!browserTabStateDocument.dashboardTabIsOpen) {
            launchConfigurationNames.push(integratedDashboardLaunchConfigurationName);
        }

        if (!browserTabStateDocument.webTabIsOpen) {
            launchConfigurationNames.push(integratedWebLaunchConfigurationName);
        }

        if (launchConfigurationNames.length === 0) {
            outputChannel.appendLine(`Skipping startup auto launch for '${reason}' because the full stack is already healthy and the browser tabs are already open.`);
            return;
        }

        outputChannel.appendLine(`Full stack is already healthy. Opening missing integrated browser tabs: ${launchConfigurationNames.join(', ')}.`);

        for (const launchConfigurationName of launchConfigurationNames) {
            await startNamedDebugConfiguration(outputChannel, `startup auto launch (${reason})`, launchConfigurationName);
        }

        return;
    }

    if (fullStackRuntimeStateDocument?.status === fullStackRunningStatus) {
        outputChannel.appendLine(`Runtime state claims the full stack is running, but endpoint health checks failed for ${fullStackReadinessStatus.dashboardAddress} and ${fullStackReadinessStatus.webHealthAddress}.`);
        await deleteStaleFullStackRuntimeState(workspaceRootPath, outputChannel);
    }

    outputChannel.appendLine(`Auto-launching '${fullStackLaunchConfigurationName}' during startup (${reason}) because the full stack is not currently healthy.`);
    await startNamedDebugConfiguration(outputChannel, `startup auto launch (${reason})`, fullStackLaunchConfigurationName);
}

function registerFullStackCommand(context, outputChannel, commandIdentifier, debugConfigurationName) {
    const commandRegistration = vscode.commands.registerCommand(commandIdentifier, async () => {
        return await executeSmartFullStackCommand(outputChannel, commandIdentifier, debugConfigurationName);
    });

    context.subscriptions.push(commandRegistration);
}

// ── workspace-android custom task provider ─────────────────────────────────
//
// VS Code tasks of type "workspace-android" are executed by this provider via
// CustomExecution. CustomExecution runs entirely inside the workspace extension
// host, so vscode.commands.executeCommand works and VS Code automatically
// routes the call to the UI-kind dev-container-host-control extension on the
// local host — even when this extension runs inside a remote dev container.
//
// This is the only mechanism that can trigger host-side extension logic from a
// VS Code preLaunchTask without relying on `code --command`, which is not
// supported in the remote container CLI shim.

const workspaceAndroidTaskType = 'workspace-android';
const workspaceBrowserTaskType = 'workspace-browser';

// Command IDs for the UI-kind dev-container-host-control extension.
const hostControlExtensionId = 'karolis-mauragas.dev-container-host-control';
const startEmulatorIfNeededCommandId = 'devContainerHostControl.startEmulatorIfNeeded';
const installBuiltAndroidAppCommandId = 'devContainerHostControl.installBuiltAndroidApp';
const captureAndroidAppLogsCommandId = 'devContainerHostControl.captureAndroidAppLogs';
const startEmulatorCommandId = 'devContainerHostControl.startEmulator';
// The host companion source normally lives in a sibling checkout of the
// vscode-extensions repository next to the consuming repository. The in-repo
// layout remains as a fallback for consumers that vendor the extensions.
const hostControlExtensionPackageRelativePaths = [
    '../vscode-extensions/extensions/dev-container-host-control/package.json',
    '.devcontainer/vscode-extensions/extensions/dev-container-host-control/package.json',
];

function parseExtensionVersion(version) {
    const withoutBuildMetadata = String(version ?? '').trim().split('+')[0];
    const [core, prerelease = ''] = withoutBuildMetadata.split('-', 2);
    const parts = core.split('.').map((part) => {
        const numericPart = Number.parseInt(part, 10);
        return Number.isFinite(numericPart) ? numericPart : 0;
    });

    return { parts, prerelease };
}

// Returns -1, 0, or 1 for left <, ==, > right. Handles the dotted numeric
// versions used by these extensions, with a release ranking above any
// prerelease of the same core version.
function compareExtensionVersions(leftVersion, rightVersion) {
    const left = parseExtensionVersion(leftVersion);
    const right = parseExtensionVersion(rightVersion);
    const partCount = Math.max(left.parts.length, right.parts.length);

    for (let index = 0; index < partCount; index += 1) {
        const leftPart = left.parts[index] ?? 0;
        const rightPart = right.parts[index] ?? 0;

        if (leftPart !== rightPart) {
            return leftPart < rightPart ? -1 : 1;
        }
    }

    if (left.prerelease === right.prerelease) {
        return 0;
    }

    if (left.prerelease.length === 0) {
        return 1;
    }

    if (right.prerelease.length === 0) {
        return -1;
    }

    return left.prerelease < right.prerelease ? -1 : 1;
}

async function pathExistsOnDisk(candidatePath) {
    try {
        await fs.access(candidatePath);
        return true;
    } catch {
        return false;
    }
}

// Read and validate the companion version from one candidate manifest.
// Returns the trimmed version, or null (after logging) when the manifest
// has no usable version string. Read/parse failures throw so the caller can
// record them and try the next candidate path.
async function readHostControlCompanionVersion(packageJsonPath, outputChannel) {
    const packageJson = JSON.parse(await fs.readFile(packageJsonPath, 'utf8'));
    const version = typeof packageJson.version === 'string' ? packageJson.version.trim() : '';

    if (version.length === 0) {
        outputChannel.appendLine(`Host companion package.json at ${packageJsonPath} did not contain a version.`);
        return null;
    }

    return version;
}

// Candidate VSIX locations, in preference order. Resolve the VSIX next to
// the manifest that supplied the version, not blindly inside the consuming
// repo: the source may be a sibling checkout while the packaged VSIX lives
// in the consuming repo's .devcontainer/dist (where the dev container
// lifecycle builds it), or in the extension folder itself (where
// `vsce package` writes it). `vsce package` writes
// <name>-<version>.vsix; consuming lifecycles may copy it into dist renamed
// with the publisher prefix, so accept both file names in both locations.
function buildHostControlVsixCandidatePaths(workspaceRootPath, extensionDirectoryPath, version) {
    const plainVsixFileName = `dev-container-host-control-${version}.vsix`;
    const prefixedVsixFileName = `karolis-mauragas.${plainVsixFileName}`;
    const extensionRepositoryRootPath = path.join(extensionDirectoryPath, '..', '..');

    return [...new Set([
        path.join(workspaceRootPath, '.devcontainer', 'dist', prefixedVsixFileName),
        path.join(workspaceRootPath, '.devcontainer', 'dist', plainVsixFileName),
        path.join(extensionDirectoryPath, plainVsixFileName),
        path.join(extensionDirectoryPath, prefixedVsixFileName),
        path.join(extensionRepositoryRootPath, plainVsixFileName),
        path.join(extensionRepositoryRootPath, prefixedVsixFileName),
    ])];
}

// Pick the first candidate that exists on disk; when none do, fall back to
// the most-preferred candidate path so callers can report where the package
// was expected.
async function resolveExistingVsixCandidate(vsixCandidatePaths) {
    for (const candidatePath of vsixCandidatePaths) {
        if (await pathExistsOnDisk(candidatePath)) {
            return { vsixPath: candidatePath, vsixExists: true };
        }
    }

    return { vsixPath: vsixCandidatePaths[0], vsixExists: false };
}

async function getHostControlExtensionSourceMetadata(outputChannel) {
    const workspaceFolders = vscode.workspace.workspaceFolders;

    if (!workspaceFolders || workspaceFolders.length === 0) {
        return null;
    }

    const workspaceRootPath = workspaceFolders[0].uri.fsPath;
    let lastError = null;

    for (const relativePath of hostControlExtensionPackageRelativePaths) {
        const packageJsonPath = path.resolve(workspaceRootPath, ...relativePath.split('/'));

        try {
            const version = await readHostControlCompanionVersion(packageJsonPath, outputChannel);

            if (!version) {
                return null;
            }

            const vsixCandidatePaths = buildHostControlVsixCandidatePaths(workspaceRootPath, path.dirname(packageJsonPath), version);
            const { vsixPath, vsixExists } = await resolveExistingVsixCandidate(vsixCandidatePaths);
            const vsixUri = typeof vscode.Uri.file === 'function'
                ? vscode.Uri.file(vsixPath)
                : { fsPath: vsixPath };

            return {
                version,
                vsixUri,
                vsixPath,
                vsixExists,
                packageJsonPath,
            };
        } catch (error) {
            lastError = error;
        }
    }

    const message = lastError instanceof Error ? lastError.message : String(lastError);
    outputChannel.appendLine(`Failed to read host companion package.json: ${message}`);
    return null;
}

function getHostControlInstallResult(attempted, succeeded, sourceVersion, installedVersion, error) {
    return {
        attempted,
        succeeded,
        sourceVersion,
        installedVersion,
        ...(error ? { error } : {}),
    };
}

function getExtensionVersion(extension) {
    return typeof extension?.packageJSON?.version === 'string'
        ? extension.packageJSON.version.trim()
        : null;
}

async function uninstallExtensionIfPresent(extensionId, writeEmitter, outputChannel, messages) {
    const installedExtension = vscode.extensions.getExtension(extensionId);

    if (!installedExtension) {
        return false;
    }

    writeEmitter.fire(messages.beforeOutputMessage);
    outputChannel.appendLine(messages.beforeLogMessage);

    try {
        await vscode.commands.executeCommand('workbench.extensions.uninstallExtension', extensionId);
    } catch (uninstallError) {
        const uninstallErrorMessage = uninstallError instanceof Error ? uninstallError.message : String(uninstallError);
        outputChannel.appendLine(`${messages.failureLogPrefix}: ${uninstallErrorMessage}`);
        writeEmitter.fire(`${messages.failureOutputPrefix}: ${uninstallErrorMessage}\r\n`);
    }

    return true;
}

function shouldForceInstallHostControlCompanion(options) {
    return options?.forceInstall === true;
}

async function confirmHostControlInstall(writeEmitter, outputChannel, sourceMetadata, installedVersion) {
    const actionLabel = installedVersion ? 'Update' : 'Install';
    const selection = await vscode.window.showWarningMessage(
        `${actionLabel} the Dev Container Host Control companion (version ${sourceMetadata.version}) on the local VS Code host from ${sourceMetadata.vsixPath}? This replaces code running locally with the packaged extension.${installedVersion ? ` Currently installed: ${installedVersion}.` : ''}`,
        { modal: true },
        actionLabel,
    );

    if (selection !== actionLabel) {
        const message = 'Host companion install cancelled by the user.';
        outputChannel.appendLine(message);
        writeEmitter.fire(`${message}\r\n`);
        return false;
    }

    return true;
}

async function tryInstallOrUpdateHostControlExtension(writeEmitter, outputChannel, options) {
    const forceInstall = shouldForceInstallHostControlCompanion(options);
    const sourceMetadata = await getHostControlExtensionSourceMetadata(outputChannel);

    if (!sourceMetadata) {
        return getHostControlInstallResult(false, false, null, null, null);
    }

    const installedExtension = vscode.extensions.getExtension(hostControlExtensionId);
    const installedVersion = getExtensionVersion(installedExtension);

    // Automatic installs only ever move forward: refuse downgrades and
    // no-ops. The explicit install task passes forceInstall to reinstall
    // the current version on purpose.
    if (!forceInstall && installedVersion
        && compareExtensionVersions(sourceMetadata.version, installedVersion) <= 0) {
        outputChannel.appendLine(`Android Host Control companion is already at version ${installedVersion} (source is ${sourceMetadata.version}); not installing.`);
        return getHostControlInstallResult(false, false, sourceMetadata.version, installedVersion, null);
    }

    if (!sourceMetadata.vsixExists) {
        const message = `Host companion VSIX was not found at ${sourceMetadata.vsixPath}. Package it first (npm run package:dev-container-host-control in the vscode-extensions checkout), then retry.`;
        outputChannel.appendLine(message);
        writeEmitter.fire(`${message}\r\n`);
        return getHostControlInstallResult(false, false, sourceMetadata.version, installedVersion, message);
    }

    // Installing an extension replaces executable code on the local host.
    // Except for the explicit install task (forceInstall + skipConfirmation,
    // invoked deliberately by the user), require confirmation.
    if (!(forceInstall && options?.skipConfirmation === true)
        && !await confirmHostControlInstall(writeEmitter, outputChannel, sourceMetadata, installedVersion)) {
        return getHostControlInstallResult(false, false, sourceMetadata.version, installedVersion, 'Host companion install cancelled by the user.');
    }

    await uninstallExtensionIfPresent(hostControlExtensionId, writeEmitter, outputChannel, {
        beforeOutputMessage: `Removing existing Android Host Control companion '${hostControlExtensionId}' before reinstall...\r\n`,
        beforeLogMessage: `Removing existing host companion extension '${hostControlExtensionId}' before reinstall.`,
        failureLogPrefix: 'Existing host companion uninstall failed',
        failureOutputPrefix: 'Could not uninstall current host companion automatically',
    });

    const installMessage = installedVersion
        ? `Updating Android Host Control companion from ${installedVersion} to ${sourceMetadata.version}...\r\n`
        : `Installing Android Host Control companion ${sourceMetadata.version}...\r\n`;
    writeEmitter.fire(installMessage);
    outputChannel.appendLine(`Installing host companion from ${sourceMetadata.vsixUri.fsPath}`);

    try {
        await vscode.commands.executeCommand('workbench.extensions.installExtension', sourceMetadata.vsixUri);
        return getHostControlInstallResult(true, true, sourceMetadata.version, installedVersion, null);
    } catch (installError) {
        const installErrorMessage = installError instanceof Error ? installError.message : String(installError);
        outputChannel.appendLine(`Auto-install failed: ${installErrorMessage}`);
        return getHostControlInstallResult(true, false, sourceMetadata.version, installedVersion, installErrorMessage);
    }
}

function assertTrustedWorkspaceForHostRoutedWork() {
    if (!vscode.workspace.isTrusted) {
        throw new Error('Trust the workspace before using Dev Container Workspace Control Android host workflows.');
    }
}

async function runInstallHostControlCompanion(writeEmitter, outputChannel) {
    assertTrustedWorkspaceForHostRoutedWork();

    // The user explicitly ran the install task, which is the consent for
    // this reinstall; automatic flows must confirm (see
    // tryInstallOrUpdateHostControlExtension).
    const installResult = await tryInstallOrUpdateHostControlExtension(writeEmitter, outputChannel, { forceInstall: true, skipConfirmation: true });

    if (!installResult.succeeded && installResult.error) {
        writeEmitter.fire(`Android Host Control companion install failed: ${installResult.error}\r\n`);
        throw new Error(installResult.error);
    }

    if (!installResult.succeeded && !installResult.attempted) {
        writeEmitter.fire('Android Host Control companion is already installed at the current source version.\r\n');
        writeEmitter.fire('If the README or icon still looks stale, reload the VS Code window and reopen the extension details pane.\r\n');
        return;
    }

    if (!installResult.succeeded) {
        const message = installResult.error ?? 'Unknown installation failure.';
        writeEmitter.fire(`Android Host Control companion install failed: ${message}\r\n`);
        throw new Error(message);
    }

    writeEmitter.fire('Android Host Control companion installed on the local VS Code host.\r\n');
    writeEmitter.fire('Reload the VS Code window if the extension details pane still shows the old README or icon.\r\n');
}

async function getAvailableHostControlCommands(writeEmitter, outputChannel, options) {
    const installResult = await tryInstallOrUpdateHostControlExtension(writeEmitter, outputChannel, options);
    let allCommands = await vscode.commands.getCommands(true);

    if (installResult.succeeded) {
        writeEmitter.fire('Extension installed — waiting for activation...\r\n');
        await delay(4000);
        allCommands = await vscode.commands.getCommands(true);
    }

    return {
        allCommands,
        installResult,
    };
}

// Probes an adb server with its smart-socket protocol (`host:devices`
// request, `OKAY` + length-prefixed device list response) instead of a
// bare TCP connect: any listening socket would pass a TCP probe, but
// only a real adb server answers the framed request. Bridge state is
// only written/overwritten on this stronger evidence.
function probeAdbServerEndpoint(host, port, timeoutMilliseconds) {
    return new Promise((resolve) => {
        const socket = net.createConnection({ host, port });
        let probeResolved = false;
        let responseBuffer = '';

        const finalizeProbe = (isReachable) => {
            if (probeResolved) {
                return;
            }

            probeResolved = true;
            socket.destroy();
            resolve(isReachable);
        };

        socket.setTimeout(timeoutMilliseconds);
        socket.on('connect', () => {
            const service = 'host:devices';
            socket.write(`${service.length.toString(16).padStart(4, '0')}${service}`);
        });
        socket.on('data', (chunk) => {
            responseBuffer += chunk.toString('utf8');

            if (responseBuffer.startsWith('OKAY')) {
                const lengthPrefix = responseBuffer.slice(4, 8);

                if (lengthPrefix.length < 4) {
                    return;
                }

                const payloadLength = Number.parseInt(lengthPrefix, 16);

                if (Number.isNaN(payloadLength)) {
                    finalizeProbe(false);
                    return;
                }

                if (responseBuffer.length >= 8 + payloadLength) {
                    finalizeProbe(true);
                }

                return;
            }

            if (responseBuffer.length >= 4) {
                finalizeProbe(false);
            }
        });
        socket.on('timeout', () => finalizeProbe(false));
        socket.on('error', () => finalizeProbe(false));
    });
}

function formatAdbBridgeEndpointForDiagnostic(host, port) {
    return host.includes(':') && !host.startsWith('[')
        ? `[${host}]:${port}`
        : `${host}:${port}`;
}

async function readAndroidAdbBridgeRuntimeState(workspaceRootPath, outputChannel) {
    if (!workspaceRootPath) {
        return undefined;
    }

    const runtimeStatePaths = getRuntimeStatePaths(workspaceRootPath);

    try {
        const rawContents = await fs.readFile(runtimeStatePaths.androidAdbBridgeRuntimeStateFilePath, 'utf8');
        const runtimeStateDocument = JSON.parse(rawContents);
        const adbServerAddress = runtimeStateDocument?.adbServerAddress;
        const adbServerPort = runtimeStateDocument?.adbServerPort;

        if (typeof adbServerAddress !== 'string'
            || !/^[A-Za-z0-9._:\[\]-]+$/.test(adbServerAddress)
            || typeof adbServerPort !== 'number'
            || !Number.isInteger(adbServerPort)
            || adbServerPort < 1
            || adbServerPort > 65535) {
            outputChannel.appendLine('Recorded Android adb bridge runtime state is malformed; ignoring it as a probe candidate.');
            return undefined;
        }

        return {
            adbServerAddress,
            adbServerPort,
            rawContents,
        };
    } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
            return undefined;
        }

        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine(`Could not read recorded Android adb bridge runtime state; ignoring it as a probe candidate: ${message}`);
        return undefined;
    }
}

function delay(delayMilliseconds) {
    return new Promise((resolve) => setTimeout(resolve, delayMilliseconds));
}

function parseLinuxRouteGatewayAddress(gatewayHexValue) {
    if (typeof gatewayHexValue !== 'string' || !/^[0-9a-fA-F]{8}$/.test(gatewayHexValue)) {
        return undefined;
    }

    const gatewayOctets = [];

    for (let index = 0; index < gatewayHexValue.length; index += 2) {
        gatewayOctets.unshift(Number.parseInt(gatewayHexValue.slice(index, index + 2), 16));
    }

    return gatewayOctets.join('.');
}

async function getLinuxDockerHostGatewayCandidate(outputChannel) {
    if (process.platform !== 'linux') {
        return undefined;
    }

    try {
        const routeTableContents = await fs.readFile('/proc/net/route', 'utf8');
        const routeLines = routeTableContents
            .split('\n')
            .map((routeLine) => routeLine.trim())
            .filter((routeLine) => routeLine.length > 0);

        for (const routeLine of routeLines.slice(1)) {
            const routeColumns = routeLine.split(/\s+/);

            if (routeColumns.length < 3 || routeColumns[1] !== '00000000') {
                continue;
            }

            const gatewayAddress = parseLinuxRouteGatewayAddress(routeColumns[2]);

            if (gatewayAddress && gatewayAddress !== '0.0.0.0') {
                outputChannel.appendLine(`Derived Linux Docker host gateway candidate from /proc/net/route: ${gatewayAddress}`);
                return gatewayAddress;
            }
        }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine(`Could not derive Linux Docker host gateway candidate from /proc/net/route: ${message}`);
    }

    return undefined;
}

async function getAndroidAdbBridgeProbeEndpoints(outputChannel, recordedBridge) {
    const probeEndpoints = [];

    // A bridge endpoint ensure (or a shim/tunnel/custom-IP setup) just
    // recorded is a first-class probe candidate — including localhost,
    // which the defaults below deliberately skip because the container's
    // own adb daemon can answer there. This preflight only probes the
    // recorded localhost endpoint when recorded state says a bridge was
    // intentionally handed off to it.
    if (recordedBridge) {
        probeEndpoints.push({
            host: recordedBridge.adbServerAddress,
            port: recordedBridge.adbServerPort,
        });
        outputChannel.appendLine(`Including recorded Android adb bridge endpoint ${formatAdbBridgeEndpointForDiagnostic(recordedBridge.adbServerAddress, recordedBridge.adbServerPort)} as a probe candidate.`);
    }

    for (const host of androidAdbBridgeHosts) {
        probeEndpoints.push({ host, port: androidAdbBridgePort });
    }

    const dockerHostGatewayCandidate = await getLinuxDockerHostGatewayCandidate(outputChannel);

    if (dockerHostGatewayCandidate
        && !probeEndpoints.some((endpoint) => endpoint.host === dockerHostGatewayCandidate && endpoint.port === androidAdbBridgePort)) {
        probeEndpoints.splice(Math.max(probeEndpoints.length - 1, 0), 0, {
            host: dockerHostGatewayCandidate,
            port: androidAdbBridgePort,
        });
    }

    outputChannel.appendLine('Skipping unrecorded localhost Android adb bridge probe in the dev-container preflight because localhost:5037 can be the container\'s own adb daemon. The later deploy task will validate localhost tunnel scenarios if needed.');

    return probeEndpoints;
}

async function findReachableAndroidAdbBridgeHost(outputChannel, options = {}) {
    const recordedBridge = options.recordedBridge;
    const probeEndpoints = await getAndroidAdbBridgeProbeEndpoints(outputChannel, recordedBridge);
    const probeHosts = probeEndpoints.map((endpoint) => formatAdbBridgeEndpointForDiagnostic(endpoint.host, endpoint.port));
    const probeAttemptCount = options.probeAttemptCount ?? androidAdbBridgeProbeAttemptCount;
    const probeRetryDelayMilliseconds = options.probeRetryDelayMilliseconds ?? androidAdbBridgeProbeRetryDelayMilliseconds;
    const probeEndpoint = options.probeAndroidAdbBridgeEndpoint
        ?? ((host, port) => probeAdbServerEndpoint(host, port, androidAdbBridgeProbeTimeoutMilliseconds));

    for (let attemptIndex = 1; attemptIndex <= probeAttemptCount; attemptIndex += 1) {
        outputChannel.appendLine(`Android adb bridge probe attempt ${attemptIndex} of ${probeAttemptCount}.`);

        for (const endpoint of probeEndpoints) {
            const endpointLabel = formatAdbBridgeEndpointForDiagnostic(endpoint.host, endpoint.port);
            outputChannel.appendLine(`Probing Android adb bridge at ${endpointLabel} from the dev container.`);
            const isReachable = await probeEndpoint(endpoint.host, endpoint.port);

            if (isReachable) {
                outputChannel.appendLine(`Android adb bridge is reachable at ${endpointLabel}.`);
                return {
                    reachableBridgeHost: endpoint.host,
                    reachableBridgePort: endpoint.port,
                    probeHosts,
                    attemptCount: attemptIndex,
                    recordedBridge,
                };
            }
        }

        if (attemptIndex < probeAttemptCount) {
            outputChannel.appendLine(`Android adb bridge is still unreachable. Waiting ${probeRetryDelayMilliseconds}ms before the next attempt.`);
            await delay(probeRetryDelayMilliseconds);
        }
    }

    outputChannel.appendLine(`Android adb bridge is not reachable from the dev container after ${probeAttemptCount} attempts. Tried hosts: ${probeHosts.join(', ')}.`);
    return {
        reachableBridgeHost: undefined,
        reachableBridgePort: undefined,
        probeHosts,
        attemptCount: probeAttemptCount,
        recordedBridge,
    };
}

async function ensureAndroidAdbBridgeIsReachable(writeEmitter, outputChannel, options = {}) {
    const bridgeProbeResult = await findReachableAndroidAdbBridgeHost(outputChannel, options);

    if (bridgeProbeResult.reachableBridgeHost) {
        writeEmitter.fire(`Android emulator ready. Host adb bridge reachable at ${formatAdbBridgeEndpointForDiagnostic(bridgeProbeResult.reachableBridgeHost, bridgeProbeResult.reachableBridgePort)}.\r\n`);
        return bridgeProbeResult;
    }

    throw new Error(
        'Android host adb bridge is not reachable from the dev container. ' +
        `Tried hosts: ${bridgeProbeResult.probeHosts.join(', ')}. ` +
        'Make sure the host adb server is exposed on port 5037 (for example `adb kill-server && adb -a start-server`). ' +
        'If you are using a remote dev container or Codespace, create an SSH reverse tunnel to localhost:5037 and retry.',
    );
}

async function runAndroidAdbBridgePreflight(writeEmitter, outputChannel, options = {}) {
    const workspaceRootPath = getWorkspaceRootPath();
    const recordedBridge = await readAndroidAdbBridgeRuntimeState(workspaceRootPath, outputChannel);
    let runtimeStateWriteAttempted = false;

    writeEmitter.fire('Skipping unrecorded localhost Android adb bridge probe in the dev-container preflight to avoid false positives from the container-local adb daemon.\r\n');

    try {
        const bridgeProbeResult = await ensureAndroidAdbBridgeIsReachable(writeEmitter, outputChannel, {
            ...options,
            recordedBridge,
        });

        if (workspaceRootPath && bridgeProbeResult.reachableBridgeHost) {
            const recordedStateStillMatchesReachableEndpoint = recordedBridge
                && recordedBridge.adbServerAddress === bridgeProbeResult.reachableBridgeHost
                && recordedBridge.adbServerPort === bridgeProbeResult.reachableBridgePort;

            if (recordedStateStillMatchesReachableEndpoint) {
                // The adb-protocol probe just re-verified the recorded
                // endpoint (possibly a shim/tunnel/custom-IP handoff from
                // ensure): keep that state byte-for-byte instead of
                // overwriting it with a default-host write.
                outputChannel.appendLine(`Keeping recorded Android adb bridge runtime state at ${formatAdbBridgeEndpointForDiagnostic(bridgeProbeResult.reachableBridgeHost, bridgeProbeResult.reachableBridgePort)} because this preflight re-verified it.`);
            } else {
                // Only an adb-protocol-verified endpoint reaches this
                // write, so a bare TCP listener can never overwrite a
                // recorded bridge handoff.
                runtimeStateWriteAttempted = true;
                await writeAndroidAdbBridgeRuntimeState(workspaceRootPath, bridgeProbeResult.reachableBridgeHost, outputChannel);
            }
        }
    } catch (error) {
        // Delete only state this preflight itself staled: the recorded
        // endpoint was probed first above (adb protocol, every attempt)
        // and did not answer, and the file is unchanged since it was
        // read. A recorded endpoint whose probe succeeded is a success
        // above, never a deletion; a file this preflight wrote is never
        // deleted by its own failure path.
        if (workspaceRootPath && recordedBridge && !runtimeStateWriteAttempted) {
            await deleteAndroidAdbBridgeRuntimeStateIfUnchanged(workspaceRootPath, recordedBridge.rawContents, outputChannel);
        }

        const message = error instanceof Error ? error.message : String(error);
        writeEmitter.fire(`Android host adb bridge preflight warning: ${message}\r\n`);
        writeEmitter.fire('The Full Stack + Android launch can still continue because the host-side APK install path does not depend on this bridge. MAUI debug and bridge-dependent adb tasks can still fail until port 5037 is reachable.\r\n');
        outputChannel.appendLine(`Android host adb bridge preflight warning: ${message}`);

        if (options.throwOnFailure === true) {
            // Callers that already saw a ready device through the container
            // bridge need this failure propagated so their host-companion
            // fallback is reachable; other callers keep the best-effort
            // no-throw behaviour above so a missing bridge cannot block a
            // launch whose host-side install path does not need it.
            throw error;
        }
    }
}

function shouldFallBackToBridgedAndroidInstall(error, companionCommandWasExecuted) {
    if (!companionCommandWasExecuted) {
        // The companion is missing, not yet activated, or its command could
        // not be enumerated — the bridge is the only remaining install path.
        return true;
    }

    // The companion ran and failed. Only device-visibility failures (the
    // case the bridge exists for: the UI host's adb server cannot see a
    // phone plugged into the Docker host) fall back; deterministic failures
    // such as missing build metadata, a generic "adb failed", or a
    // not-registered/not-available companion would just fail again (or mask
    // the original error) through the bridge. Note that a missing/
    // not-activated companion never reaches this branch: it fails before
    // execution, which the companionCommandWasExecuted check above covers.
    const message = error instanceof Error ? error.message : String(error);
    // The command-not-found alternative is narrowed to VS Code's
    // command-not-registered shape (a quoted command id), so a generic
    // shell/adb "command not found" from an executed companion is not
    // mistaken for a missing companion. A companion that was never
    // executed is already covered by the check above.
    return /no[^.]{0,40}(device|emulator)|device[^.]{0,40}not found|command\s+['"][^'"]+['"]\s+not found/i.test(message);
}

async function runInstallBuiltApp(writeEmitter, outputChannel) {
    assertTrustedWorkspaceForHostRoutedWork();

    let companionFailure;
    let companionCommandWasExecuted = false;

    try {
        const hostControlCommandState = await getAvailableHostControlCommands(writeEmitter, outputChannel);

        if (!hostControlCommandState.allCommands.includes(installBuiltAndroidAppCommandId)) {
            throw new Error(
                'Android Host Control companion is not installed on your local VS Code host, or it has not activated the built-app install command yet. ' +
                'Run the "install: Android Host Control companion" task and reload the VS Code window if needed.',
            );
        }

        writeEmitter.fire('Installing the built Android app through the local host companion...\r\n');
        companionCommandWasExecuted = true;
        await vscode.commands.executeCommand(installBuiltAndroidAppCommandId);
        writeEmitter.fire('Built Android app installed and launched through the local host companion.\r\n');
        return;
    } catch (error) {
        companionFailure = error;
    }

    const companionFailureMessage = companionFailure instanceof Error
        ? companionFailure.message
        : String(companionFailure);

    if (!shouldFallBackToBridgedAndroidInstall(companionFailure, companionCommandWasExecuted)) {
        throw companionFailure;
    }

    // The host companion runs on the VS Code UI host, whose adb server cannot
    // see a phone plugged into the Docker/devcontainer host when those are
    // different machines. Fall back to installing through the container-side
    // adb bridge (ensure script -> host adb server) before giving up.
    outputChannel.appendLine(`Host companion install failed; falling back to container-side bridged adb install: ${companionFailureMessage}`);
    writeEmitter.fire(`Host companion install unavailable (${companionFailureMessage}). Falling back to container-side bridged adb install...\r\n`);
    await runBridgeAndroidInstall(writeEmitter, outputChannel, companionFailureMessage);
}

async function runCaptureAndroidAppLogs(writeEmitter, outputChannel) {
    assertTrustedWorkspaceForHostRoutedWork();

    const hostControlCommandState = await getAvailableHostControlCommands(writeEmitter, outputChannel);
    const workspaceRootPath = getWorkspaceRootPath();
    const runtimeStatePaths = workspaceRootPath
        ? getRuntimeStatePaths(workspaceRootPath)
        : undefined;
    const previousLogSnapshotModifiedTimeMilliseconds = runtimeStatePaths
        ? await getFileModificationTimeMilliseconds(runtimeStatePaths.androidLogcatRuntimeStateFilePath)
        : undefined;

    if (!hostControlCommandState.allCommands.includes(captureAndroidAppLogsCommandId)) {
        throw new Error(
            'Android Host Control companion is not installed on your local VS Code host, or it has not activated the Android log-capture command yet. ' +
            'Run the "install: Android Host Control companion" task and reload the VS Code window if needed.',
        );
    }

    writeEmitter.fire('Capturing Android app logs through the local host companion...\r\n');
    await vscode.commands.executeCommand(captureAndroidAppLogsCommandId);

    if (!runtimeStatePaths) {
        writeEmitter.fire('Android app log snapshot captured through the local host companion.\r\n');
        return;
    }

    const refreshedLogSnapshotModifiedTimeMilliseconds = await getFileModificationTimeMilliseconds(
        runtimeStatePaths.androidLogcatRuntimeStateFilePath,
    );
    const logSnapshotWasRefreshed = typeof refreshedLogSnapshotModifiedTimeMilliseconds === 'number'
        && (typeof previousLogSnapshotModifiedTimeMilliseconds !== 'number'
            || refreshedLogSnapshotModifiedTimeMilliseconds > previousLogSnapshotModifiedTimeMilliseconds);

    if (!logSnapshotWasRefreshed) {
        throw new Error(
            `Android app log snapshot was not refreshed at ${runtimeStatePaths.androidLogcatRuntimeStateFilePath}. ` +
            'Rerun the host log-capture task after verifying the host companion can access adb on the local machine.',
        );
    }

    writeEmitter.fire(`Android app log snapshot captured to ${runtimeStatePaths.androidLogcatRuntimeStateFilePath}.\r\n`);
}

async function closeWorkspaceWebBrowserTabs(writeEmitter, outputChannel) {
    assertTrustedWorkspaceForHostRoutedWork();

    const workspaceRootPath = getWorkspaceRootPath();

    if (!workspaceRootPath) {
        const message = 'Skipping Web browser-tab cleanup because no file-backed workspace folder is available.';
        writeEmitter.fire(`${message}\r\n`);
        outputChannel.appendLine(message);
        return;
    }

    const trackedBrowserTargets = await getTrackedBrowserTargets(workspaceRootPath);
    const webTabRecords = getCurrentBrowserTabRecords(trackedBrowserTargets)
        .filter((tabRecord) => tabRecord.snapshot.matchesWebTarget
            && isClosableIntegratedBrowserTab(tabRecord.snapshot));

    if (webTabRecords.length === 0) {
        const message = 'No existing Web integrated-browser tabs were open.';
        writeEmitter.fire(`${message}\r\n`);
        outputChannel.appendLine(message);
        return;
    }

    const tabWasClosed = await vscode.window.tabGroups.close(
        webTabRecords.map((tabRecord) => tabRecord.tab),
        true,
    );

    if (!tabWasClosed) {
        throw new Error('VS Code did not close the existing Web integrated-browser tabs.');
    }

    const message = `Closed ${webTabRecords.length} existing Web integrated-browser tab(s) before opening a fresh launch tab.`;
    writeEmitter.fire(`${message}\r\n`);
    outputChannel.appendLine(message);
    await writeBrowserTabStateSnapshot(outputChannel, 'closed Web browser tabs');
}

function killChildProcessTree(child) {
    if (!child.pid) {
        return Promise.resolve();
    }

    if (process.platform === 'win32') {
        // Negative-pid process-group kill is POSIX-only; taskkill /T walks
        // the Windows process tree. Returned as a promise so callers can
        // await the cleanup instead of racing it.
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

function execFileAsync(executablePath, executableArguments, options = {}) {
    return new Promise((resolve, reject) => {
        const timeoutMilliseconds = options.timeoutMilliseconds ?? 120_000;
        const maximumOutputLength = 16 * 1024 * 1024;
        let standardOutput = '';
        let standardError = '';
        let timedOut = false;
        let maximumOutputExceeded = false;
        let spawnFailure = null;
        let childHasExited = false;

        // spawn (not execFile) because execFile's detached option does not
        // create a new process group in this Node runtime, which silently
        // broke group kills. detached puts the child in its own process
        // group so a timeout can kill the whole tree (bash script +
        // adb/python grandchildren), not just the direct child.
        const child = childProcess.spawn(executablePath, executableArguments, {
            cwd: options.cwd,
            env: options.env,
            windowsHide: true,
            detached: process.platform !== 'win32',
        });

        let outputByteLength = 0;

        const appendOutput = (isStandardError, chunk) => {
            // Stop appending once the cap tripped: the tree kill below is
            // asynchronous, and a flooding child must not keep growing
            // these strings while the kill is in flight. Count bytes, not
            // UTF-16 code units, so multi-byte output cannot slip past.
            if (maximumOutputExceeded) {
                return;
            }

            if (isStandardError) {
                standardError += chunk;
            } else {
                standardOutput += chunk;
            }

            outputByteLength += Buffer.byteLength(chunk, 'utf8');

            if (outputByteLength > maximumOutputLength) {
                maximumOutputExceeded = true;
                if (!childHasExited) {
                    void killChildProcessTree(child);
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
            // Same exited-check as the close handler below: timer /
            // close-event ordering must never let a timeout kill race a
            // just-exited pid into pid reuse.
            if (!childHasExited) {
                void killChildProcessTree(child);
            }
        }, timeoutMilliseconds);

        child.on('close', async (exitCode, signal) => {
            childHasExited = true;
            clearTimeout(timeoutTimer);

            if (exitCode === 0 && !signal && !spawnFailure && !maximumOutputExceeded) {
                resolve({ stdout: standardOutput, stderr: standardError });
                return;
            }

            // Only kill the tree as cleanup when the child did not exit on
            // its own (exitCode stays null for a signal kill such as our
            // timeout/maxBuffer kill, while a voluntary non-zero exit sets
            // it). Killing an already-exited pid races pid reuse on
            // Windows and is a no-op group on POSIX; the await keeps the
            // win32 taskkill from racing the rejection.
            if (child.pid && exitCode === null) {
                await killChildProcessTree(child);
            }

            let reason = spawnFailure?.message ?? null;
            if (reason === null) {
                if (maximumOutputExceeded) {
                    reason = 'stdout/stderr exceeded the maximum output length';
                } else if (signal) {
                    reason = `terminated by signal ${signal}`;
                } else {
                    reason = `exited with code ${exitCode}`;
                }
            }
            const timedOutNote = timedOut ? ` (timed out after ${timeoutMilliseconds} ms)` : '';
            const failure = new Error(`Command '${executablePath} ${executableArguments.join(' ')}' failed${timedOutNote}: ${reason}`);
            failure.stdout = standardOutput;
            failure.stderr = standardError;
            failure.timedOut = timedOut;
            reject(failure);
        });
    });
}

function fireOutputLines(writeEmitter, text) {
    const lines = String(text ?? '').split(/\r?\n/);
    // Drop only the single trailing empty segment produced by a final newline;
    // interior blank lines are real diagnostics spacing and are preserved.
    if (lines.length > 0 && lines[lines.length - 1].length === 0) {
        lines.pop();
    }

    for (const line of lines) {
        writeEmitter.fire(`${line}\r\n`);
    }
}

function containsAndroidDeviceReadyMarker(standardOutput) {
    // Exact-line match only: the ensure script emits this precise stdout
    // line solely on a confirmed-ready device path. A substring anywhere
    // (banner text, a best-effort diagnostic, or stderr prose) must not
    // count as readiness.
    return String(standardOutput ?? '')
        .split(/\r\n|\r|\n/)
        .some((line) => line === 'Android device ready.');
}

/**
 * Probes for a ready Android device through the container-side adb bridge
 * (ensure-android-emulator.sh in best-effort mode). This sees phones plugged
 * into the Docker/devcontainer host that the UI-host companion's adb server
 * cannot see when VS Code UI host and Docker host are different machines.
 */
async function tryContainerSideAndroidEnsure(writeEmitter, outputChannel) {
    const workspaceRootPath = getWorkspaceRootPath();

    if (!workspaceRootPath) {
        outputChannel.appendLine('Skipping container-side Android ensure probe because no workspace folder is available.');
        return false;
    }

    const ensureScriptPath = path.join(workspaceRootPath, 'scripts', 'agent', 'ensure-android-emulator.sh');

    try {
        const { stdout, stderr } = await execFileAsync('bash', [ensureScriptPath], {
            cwd: workspaceRootPath,
            timeoutMilliseconds: 120_000,
            // Bounded probe budget: this runs on every launch, so poll briefly
            // (the strict ensure run inside the deploy task keeps the full budget).
            env: {
                ...process.env,
                WORKSPACE_ANDROID_EMULATOR_OPTIONAL: 'true',
                WORKSPACE_ANDROID_DEVICE_POLL_ATTEMPTS: '4',
            },
        });
        fireOutputLines(writeEmitter, stdout);
        fireOutputLines(writeEmitter, stderr);
        // execFileAsync resolves only on exit 0, and readiness is read from
        // stdout alone: stderr never proves a device is ready, and the
        // best-effort ensure exits use a distinct diagnostic line.
        return containsAndroidDeviceReadyMarker(stdout);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine(`Container-side Android ensure probe failed; continuing with the host companion flow: ${message}`);
        if (error && typeof error.stdout === 'string') {
            fireOutputLines(writeEmitter, error.stdout);
        }

        if (error && typeof error.stderr === 'string') {
            fireOutputLines(writeEmitter, error.stderr);
        }

        return false;
    }
}

async function runBridgeAndroidInstall(writeEmitter, outputChannel, companionFailureMessage) {
    const workspaceRootPath = getWorkspaceRootPath();

    if (!workspaceRootPath) {
        throw new Error(
            `Host companion install failed (${companionFailureMessage}) and no workspace folder is available for the container-side bridged adb install.`,
        );
    }

    const installScriptPath = path.join(workspaceRootPath, 'scripts', 'agent', 'install-android-app-via-bridge.sh');

    try {
        const { stdout, stderr } = await execFileAsync('bash', [installScriptPath], {
            cwd: workspaceRootPath,
            timeoutMilliseconds: 300_000,
            env: process.env,
        });
        fireOutputLines(writeEmitter, stdout);
        fireOutputLines(writeEmitter, stderr);
        writeEmitter.fire('Built Android app installed and launched through the container-side bridged adb.\r\n');
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine(`Container-side bridged adb install failed: ${message}`);

        if (error && typeof error.stdout === 'string') {
            fireOutputLines(writeEmitter, error.stdout);
        }

        if (error && typeof error.stderr === 'string') {
            fireOutputLines(writeEmitter, error.stderr);
        }

        throw new Error(
            `Host companion install failed (${companionFailureMessage}) and container-side bridged adb install also failed (${message}). ` +
            'Verify a device is connected and authorized through the adb bridge (ensure: Android Emulator), then retry.',
        );
    }
}

/**
 * Attempts to call startEmulatorIfNeeded on the host extension.
 *
 * Strategy:
 * 1. Install or update the host companion if the source VSIX version is newer than
 *    the currently installed local UI extension.
 * 2. Try the preferred startEmulatorIfNeeded command (skips start if already connected).
 * 3. Verify the adb bridge is reachable from the dev container.
 * 4. If that command is not registered, fall back to startEmulator (shows AVD Quick Pick).
 * 5. If the extension still cannot be reached, write a guidance message and return
 *    without throwing so the overall launch is not blocked. The subsequent
 *    deploy task will report a clear error if no emulator is connected.
 *
 * @param {vscode.EventEmitter<string>} writeEmitter
 * @param {vscode.OutputChannel} outputChannel
 */
async function runStartEmulatorIfNeeded(writeEmitter, outputChannel) {
    assertTrustedWorkspaceForHostRoutedWork();

    // A phone plugged into the Docker/devcontainer host is visible through the
    // container-side adb bridge even when the UI-host companion cannot see it.
    // Reuse it directly instead of prompting for an emulator on the UI host.
    const containerSideDeviceReady = await tryContainerSideAndroidEnsure(writeEmitter, outputChannel);

    if (containerSideDeviceReady) {
        writeEmitter.fire('Android device is already ready through the container-side adb bridge. Skipping host emulator selection.\r\n');
        try {
            await runAndroidAdbBridgePreflight(writeEmitter, outputChannel, { throwOnFailure: true });
            return;
        } catch (error) {
            // The probe saw a ready device but bridge preflight failed (for
            // example the recorded endpoint went stale between probe and
            // preflight). Fall through to the host-companion picker instead
            // of failing the launch with no recovery path.
            const message = error instanceof Error ? error.message : String(error);
            outputChannel.appendLine(`Container-side adb bridge preflight failed after a ready device was probed; falling back to host emulator selection: ${message}`);
            writeEmitter.fire('Container-side adb bridge preflight failed; falling back to host emulator selection.\r\n');
        }
    }

    const hostControlCommandState = await getAvailableHostControlCommands(writeEmitter, outputChannel);
    const allCommands = hostControlCommandState.allCommands;

    if (allCommands.includes(startEmulatorIfNeededCommandId)) {
        await vscode.commands.executeCommand(startEmulatorIfNeededCommandId);
        await runAndroidAdbBridgePreflight(writeEmitter, outputChannel);
        return;
    }

    // Auto-install did not succeed or extension not yet activated — fall back to
    // startEmulator which will show a Quick Pick to select an AVD.
    if (allCommands.includes(startEmulatorCommandId)) {
        writeEmitter.fire('Falling back to manual AVD selection...\r\n');
        await vscode.commands.executeCommand(startEmulatorCommandId);
        await runAndroidAdbBridgePreflight(writeEmitter, outputChannel);
        return;
    }

    // Could not install or reach the host extension — guide the user and continue without
    // blocking the launch. The deploy task will fail later with a clearer error if needed.
    const guidance =
        'Android Host Control companion is not installed on your local VS Code host.\r\n' +
        'Run the "install: Android Host Control companion" task from the VS Code Terminal menu,\r\n' +
        'then reload the window to enable automatic emulator start.\r\n' +
        'Continuing launch — start the emulator manually in Android Studio if needed.\r\n';
    writeEmitter.fire(guidance);
    outputChannel.appendLine('Host extension unavailable — continuing launch without emulator auto-start');
}

class WorkspaceAndroidTaskProvider {
    constructor(outputChannel) {
        this.outputChannel = outputChannel;
    }

    provideTasks() {
        return [];
    }

    resolveTask(task, _token) {
        if (task.definition.type !== workspaceAndroidTaskType) {
            return undefined;
        }

        const command = task.definition.command;
        const outputChannel = this.outputChannel;

        return new vscode.Task(
            task.definition,
            vscode.TaskScope.Workspace,
            task.name,
            workspaceAndroidTaskType,
            new vscode.CustomExecution(async () => {
                const writeEmitter = new vscode.EventEmitter();
                const closeEmitter = new vscode.EventEmitter();

                const pseudoTerminal = {
                    onDidWrite: writeEmitter.event,
                    onDidClose: closeEmitter.event,
                    open: async () => {
                        try {
                            if (command === 'startEmulatorIfNeeded') {
                                writeEmitter.fire('Starting Android emulator if needed...\r\n');
                                await runStartEmulatorIfNeeded(writeEmitter, outputChannel);
                            } else if (command === 'installBuiltApp') {
                                writeEmitter.fire('Installing the built Android app...\r\n');
                                await runInstallBuiltApp(writeEmitter, outputChannel);
                            } else if (command === 'captureAppLogs') {
                                writeEmitter.fire('Capturing Android app logs...\r\n');
                                await runCaptureAndroidAppLogs(writeEmitter, outputChannel);
                            } else if (command === 'installHostControlCompanion') {
                                writeEmitter.fire('Installing Android Host Control companion on the local VS Code host...\r\n');
                                await runInstallHostControlCompanion(writeEmitter, outputChannel);
                            } else {
                                const message = `Unknown workspace-android task command: ${command}`;
                                writeEmitter.fire(`${message}\r\n`);
                                outputChannel.appendLine(message);
                                closeEmitter.fire(1);
                                return;
                            }
                        } catch (error) {
                            const message = error instanceof Error ? error.message : String(error);
                            writeEmitter.fire(`workspace-android task failed: ${message}\r\n`);
                            outputChannel.appendLine(`workspace-android task failed: ${message}`);
                            closeEmitter.fire(1);
                            return;
                        }

                        closeEmitter.fire(0);
                    },
                    close: () => {
                        writeEmitter.dispose();
                        closeEmitter.dispose();
                    },
                };

                return pseudoTerminal;
            }),
        );
    }
}

class WorkspaceBrowserTaskProvider {
    constructor(outputChannel) {
        this.outputChannel = outputChannel;
    }

    provideTasks() {
        return [];
    }

    resolveTask(task, _token) {
        if (task.definition.type !== workspaceBrowserTaskType) {
            return undefined;
        }

        const command = task.definition.command;
        const outputChannel = this.outputChannel;

        return new vscode.Task(
            task.definition,
            vscode.TaskScope.Workspace,
            task.name,
            workspaceBrowserTaskType,
            new vscode.CustomExecution(async () => {
                const writeEmitter = new vscode.EventEmitter();
                const closeEmitter = new vscode.EventEmitter();

                const pseudoTerminal = {
                    onDidWrite: writeEmitter.event,
                    onDidClose: closeEmitter.event,
                    open: async () => {
                        try {
                            if (command === 'closeWebTabs') {
                                writeEmitter.fire('Closing existing Web integrated-browser tabs if present...\r\n');
                                await closeWorkspaceWebBrowserTabs(writeEmitter, outputChannel);
                            } else {
                                const message = `Unknown workspace-browser task command: ${command}`;
                                writeEmitter.fire(`${message}\r\n`);
                                outputChannel.appendLine(message);
                                closeEmitter.fire(1);
                                return;
                            }
                        } catch (error) {
                            const message = error instanceof Error ? error.message : String(error);
                            writeEmitter.fire(`workspace-browser task failed: ${message}\r\n`);
                            outputChannel.appendLine(`workspace-browser task failed: ${message}`);
                            closeEmitter.fire(1);
                            return;
                        }

                        closeEmitter.fire(0);
                    },
                    close: () => {
                        writeEmitter.dispose();
                        closeEmitter.dispose();
                    },
                };

                return pseudoTerminal;
            }),
        );
    }
}

function registerTaskProvider(context, outputChannel) {
    context.subscriptions.push(
        vscode.tasks.registerTaskProvider(workspaceAndroidTaskType, new WorkspaceAndroidTaskProvider(outputChannel)),
        vscode.tasks.registerTaskProvider(workspaceBrowserTaskType, new WorkspaceBrowserTaskProvider(outputChannel)),
    );
}

function registerCommands(context, outputChannel) {
    registerFullStackCommand(context, outputChannel, startFullStackCommandId, fullStackLaunchConfigurationName);
    registerFullStackCommand(context, outputChannel, startFullStackReusingBrowserTabsCommandId, fullStackReuseLaunchConfigurationName);
    registerFullStackCommand(context, outputChannel, openExistingFullStackCommandId, openExistingStackLaunchConfigurationName);

    // The Full Stack + Android command first asks the host extension to start the
    // emulator if one is not already connected, then launches the debug configuration.
    // VS Code routes the executeCommand call to the UI-kind host extension automatically,
    // even when this extension is running inside a remote dev container.
    context.subscriptions.push(
        vscode.commands.registerCommand(startNamedDebugEntryCommandId, async (requestedDebugConfigurationName) => {
            return await executeExactDebugLaunchCommand(outputChannel, startNamedDebugEntryCommandId, requestedDebugConfigurationName);
        }),
        vscode.commands.registerCommand(startFullStackWithAndroidCommandId, async () => {
            if (isRunningInDevContainer()) {
                try {
                    await vscode.commands.executeCommand('devContainerHostControl.startEmulatorIfNeeded');
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    outputChannel.appendLine(`Android emulator start skipped: ${message}`);
                }
            }

            return await startNamedDebugConfiguration(outputChannel, startFullStackWithAndroidCommandId, fullStackWithAndroidLaunchConfigurationName);
        }),
        vscode.commands.registerCommand(installBuiltAndroidAppWorkspaceCommandId, async () => {
            const writeEmitter = { fire: () => undefined };

            await runInstallBuiltApp(writeEmitter, outputChannel);

            return {
                commandIdentifier: installBuiltAndroidAppWorkspaceCommandId,
                message: 'Installed and launched the built Android app through the local host companion.',
                succeeded: true,
            };
        }),
        vscode.commands.registerCommand(captureAndroidAppLogsWorkspaceCommandId, async () => {
            const writeEmitter = { fire: () => undefined };

            await runCaptureAndroidAppLogs(writeEmitter, outputChannel);

            return {
                commandIdentifier: captureAndroidAppLogsWorkspaceCommandId,
                message: 'Captured Android app logs through the local host companion.',
                succeeded: true,
            };
        }),
    );
}

class GetWorkspaceFullStackStatusTool {
    constructor(outputChannel) {
        this.outputChannel = outputChannel;
    }

    async prepareInvocation(_options, _token) {
        return {
            invocationMessage: 'Inspecting Workspace full-stack status',
            confirmationMessages: {
                title: 'Inspect Workspace full-stack status',
                message: new vscode.MarkdownString('Read the current full-stack runtime-state and integrated-browser tab state without launching or modifying anything.'),
            },
        };
    }

    async invoke(_options, _token) {
        const fullStackToolStatus = await getFullStackToolStatus(this.outputChannel, getWorkspaceFullStackStatusToolName);
        return createLanguageModelJsonResult(buildFullStackStatusSummary(fullStackToolStatus), fullStackToolStatus);
    }
}

class GetWorkspaceDebugEntriesTool {
    constructor(outputChannel) {
        this.outputChannel = outputChannel;
    }

    async prepareInvocation(_options, _token) {
        return {
            invocationMessage: 'Inspecting visible VS Code debug entries',
            confirmationMessages: {
                title: 'Inspect visible VS Code debug entries',
                message: new vscode.MarkdownString('Read the visible VS Code debug configurations and compounds from the workspace launch settings without launching anything.'),
            },
        };
    }

    async invoke(_options, _token) {
        const debugEntryCatalog = await getVisibleDebugEntries(this.outputChannel);
        return createLanguageModelJsonResult(buildVisibleDebugEntriesSummary(debugEntryCatalog), debugEntryCatalog);
    }
}

async function startWorkspaceFullStackViaExistingCommand() {
    return await vscode.commands.executeCommand(startFullStackCommandId);
}

async function startWorkspaceFullStackReusingBrowserTabsViaExistingCommand() {
    return await vscode.commands.executeCommand(startFullStackReusingBrowserTabsCommandId);
}

async function openWorkspaceFullStackBrowserTabsViaExistingCommand() {
    return await vscode.commands.executeCommand(openExistingFullStackCommandId);
}

async function startNamedDebugEntryViaExistingCommand(debugConfigurationName) {
    return await vscode.commands.executeCommand(startNamedDebugEntryCommandId, debugConfigurationName);
}

class WorkspaceFullStackLaunchTool {
    constructor(toolName, commandIdentifier, debugConfigurationName, confirmationTitle, confirmationMessageText, invocationMessage, invokeLaunchCommand) {
        this.toolName = toolName;
        this.commandIdentifier = commandIdentifier;
        this.debugConfigurationName = debugConfigurationName;
        this.confirmationTitle = confirmationTitle;
        this.confirmationMessageText = confirmationMessageText;
        this.invocationMessage = invocationMessage;
        this.invokeLaunchCommand = invokeLaunchCommand;
    }

    async prepareInvocation(_options, _token) {
        const confirmationMessage = new vscode.MarkdownString(this.confirmationMessageText);
        confirmationMessage.appendMarkdown('\n\n');
        confirmationMessage.appendCodeblock(this.debugConfigurationName, 'text');
        confirmationMessage.appendMarkdown('\nUses the existing Workspace workspace command and debug configuration.');

        return {
            invocationMessage: this.invocationMessage,
            confirmationMessages: {
                title: this.confirmationTitle,
                message: confirmationMessage,
            },
        };
    }

    async invoke(_options, token) {
        if (token?.isCancellationRequested) {
            throw new Error('The Workspace launch was cancelled before it started.');
        }

        const launchResult = await this.invokeLaunchCommand();

        if (!launchResult || typeof launchResult !== 'object') {
            throw new Error(`The command '${this.commandIdentifier}' did not return a launch result.`);
        }

        const structuredLaunchResult = {
            toolName: this.toolName,
            ...launchResult,
        };
        const summaryText = launchResult.launchWasStarted === true
            ? `Started the existing Workspace launch flow '${launchResult.debugConfigurationName}'.`
            : launchResult.message ?? `The existing Workspace launch flow '${launchResult.debugConfigurationName}' did not start.`;

        return createLanguageModelJsonResult(summaryText, structuredLaunchResult);
    }
}

class WorkspaceNamedDebugEntryLaunchTool {
    async prepareInvocation(options, _token) {
        const debugConfigurationName = normalizeDebugConfigurationName(options.input?.debugConfigurationName);
        const confirmationMessage = new vscode.MarkdownString('Start this exact visible VS Code debug entry using the same VS Code debug-service launch path as selecting it in Run and Debug?');
        confirmationMessage.appendMarkdown('\n\n');
        confirmationMessage.appendCodeblock(debugConfigurationName, 'text');
        confirmationMessage.appendMarkdown('\nNo health probing, reuse routing, or smart orchestration logic will be applied.');

        return {
            invocationMessage: `Starting exact debug entry '${debugConfigurationName}'`,
            confirmationMessages: {
                title: 'Start exact VS Code debug entry',
                message: confirmationMessage,
            },
        };
    }

    async invoke(options, token) {
        if (token?.isCancellationRequested) {
            throw new Error('Starting the exact debug entry was cancelled before it started.');
        }

        const debugConfigurationName = normalizeDebugConfigurationName(options.input?.debugConfigurationName);

        if (debugConfigurationName.length === 0) {
            throw new Error('The exact debug entry tool requires a debugConfigurationName.');
        }

        const launchResult = await startNamedDebugEntryViaExistingCommand(debugConfigurationName);

        if (!launchResult || typeof launchResult !== 'object') {
            throw new Error(`The command '${startNamedDebugEntryCommandId}' did not return a launch result.`);
        }

        const structuredLaunchResult = {
            toolName: startWorkspaceNamedDebugEntryToolName,
            ...launchResult,
        };
        const summaryText = launchResult.launchWasStarted === true
            ? `Started the exact VS Code debug entry '${launchResult.debugConfigurationName}'.`
            : launchResult.message ?? `The exact VS Code debug entry '${debugConfigurationName}' did not start.`;

        return createLanguageModelJsonResult(summaryText, structuredLaunchResult);
    }
}

function registerLanguageModelTools(context, outputChannel) {
    context.subscriptions.push(
        vscode.lm.registerTool(getWorkspaceDebugEntriesToolName,
            new GetWorkspaceDebugEntriesTool(outputChannel)),
        vscode.lm.registerTool(getWorkspaceFullStackStatusToolName,
            new GetWorkspaceFullStackStatusTool(outputChannel)),
        vscode.lm.registerTool(startWorkspaceNamedDebugEntryToolName,
            new WorkspaceNamedDebugEntryLaunchTool()),
        vscode.lm.registerTool(startWorkspaceFullStackToolName,
            new WorkspaceFullStackLaunchTool(
                startWorkspaceFullStackToolName,
                startFullStackCommandId,
                fullStackLaunchConfigurationName,
                'Start Workspace full stack',
                'Start the standard Workspace full-stack launch flow?',
                'Starting Workspace full stack',
                startWorkspaceFullStackViaExistingCommand)),
        vscode.lm.registerTool(startWorkspaceFullStackReusingBrowserTabsToolName,
            new WorkspaceFullStackLaunchTool(
                startWorkspaceFullStackReusingBrowserTabsToolName,
                startFullStackReusingBrowserTabsCommandId,
                fullStackReuseLaunchConfigurationName,
                'Start Workspace full stack reusing browser tabs',
                'Start the Workspace full stack while reusing existing integrated browser tabs?',
                'Starting Workspace full stack with browser-tab reuse',
                startWorkspaceFullStackReusingBrowserTabsViaExistingCommand)),
        vscode.lm.registerTool(openWorkspaceFullStackBrowserTabsToolName,
            new WorkspaceFullStackLaunchTool(
                openWorkspaceFullStackBrowserTabsToolName,
                openExistingFullStackCommandId,
                openExistingStackLaunchConfigurationName,
                'Open Workspace full-stack browser tabs',
                'Open the existing Workspace dashboard and web tabs without launching the full stack again?',
                'Opening existing Workspace full-stack browser tabs',
                openWorkspaceFullStackBrowserTabsViaExistingCommand)),
    );
}

function activate(context) {
    const outputChannel = vscode.window.createOutputChannel('Dev Container Workspace Control');
    context.subscriptions.push(outputChannel);

    registerCommands(context, outputChannel);
    registerTaskProvider(context, outputChannel);
    registerLanguageModelTools(context, outputChannel);

    let startupScheduled = false;
    let autoLaunchScheduled = false;
    let browserTabStateWriteTimeout;
    let autoLaunchTimeout;

    const scheduleBrowserTabStateWrite = (reason) => {
        if (!vscode.workspace.isTrusted) {
            outputChannel.appendLine(`Skipping browser tab discovery for '${reason}' because the workspace is not trusted yet.`);
            return;
        }

        if (browserTabStateWriteTimeout !== undefined) {
            clearTimeout(browserTabStateWriteTimeout);
        }

        browserTabStateWriteTimeout = setTimeout(async () => {
            browserTabStateWriteTimeout = undefined;

            try {
                await writeBrowserTabStateSnapshot(outputChannel, reason);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                outputChannel.appendLine(`Browser tab discovery failed for '${reason}': ${message}`);
            }
        }, browserTabStateRefreshDelayMilliseconds);
    };

    context.subscriptions.push({
        dispose: () => {
            if (browserTabStateWriteTimeout !== undefined) {
                clearTimeout(browserTabStateWriteTimeout);
            }

            if (autoLaunchTimeout !== undefined) {
                clearTimeout(autoLaunchTimeout);
            }
        },
    });

    const scheduleAutoLaunch = (reason) => {
        if (autoLaunchScheduled) {
            return;
        }

        if (!vscode.workspace.isTrusted) {
            outputChannel.appendLine(`Skipping startup auto-launch scheduling for '${reason}' because the workspace is not trusted yet.`);
            return;
        }

        if (!isRunningInDevContainer()) {
            outputChannel.appendLine(`Skipping startup auto-launch scheduling for '${reason}' because the workspace is not running in a dev container.`);
            autoLaunchScheduled = true;
            return;
        }

        if (!shouldAutoLaunchFullStackOnStartup()) {
            outputChannel.appendLine(`Skipping startup auto-launch scheduling for '${reason}' because ${autoLaunchFullStackOnStartupSettingName} is disabled.`);
            autoLaunchScheduled = true;
            return;
        }

        autoLaunchScheduled = true;
        autoLaunchTimeout = setTimeout(async () => {
            autoLaunchTimeout = undefined;

            try {
                await autoLaunchFullStackOnStartup(outputChannel, reason);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                outputChannel.appendLine(`Startup auto launch failed for '${reason}': ${message}`);
            }
        }, startupAutoLaunchDelayMilliseconds);
    };

    const scheduleStartup = () => {
        if (startupScheduled) {
            return;
        }

        const serverNames = getAutoStartServerNames(outputChannel);

        if (serverNames.length === 0) {
            outputChannel.appendLine(`No MCP servers configured in ${autoStartServerSettingName}.`);
            startupScheduled = true;
            return;
        }

        startupScheduled = true;
        outputChannel.appendLine(`Scheduling MCP startup attempts for configured servers: ${serverNames.join(', ')}.`);

        for (const delayMilliseconds of retryDelayMilliseconds) {
            const timeout = setTimeout(async () => {
                outputChannel.appendLine(`Starting configured MCP servers (delay ${delayMilliseconds}ms).`);

                for (const serverName of serverNames) {
                    try {
                        outputChannel.appendLine(`Starting MCP server '${serverName}'.`);
                        await vscode.commands.executeCommand(startServerCommandId, serverName, { waitForLiveTools: true });
                        outputChannel.appendLine(`MCP startup command completed for '${serverName}'.`);
                    } catch (error) {
                        const message = error instanceof Error ? error.message : String(error);
                        outputChannel.appendLine(`MCP startup command failed for '${serverName}': ${message}`);
                    }
                }
            }, delayMilliseconds);

            context.subscriptions.push({ dispose: () => clearTimeout(timeout) });
        }
    };

    if (vscode.workspace.isTrusted) {
        scheduleStartup();
        scheduleBrowserTabStateWrite('startup');
        scheduleAutoLaunch('startup');
    } else {
        outputChannel.appendLine('Workspace is not trusted yet. Waiting before starting MCP servers.');
    }

    context.subscriptions.push(
        vscode.workspace.onDidGrantWorkspaceTrust(() => {
            outputChannel.appendLine('Workspace trust granted. Starting VS Code control automation.');
            scheduleStartup();
            scheduleBrowserTabStateWrite('workspace trust granted');
            scheduleAutoLaunch('workspace trust granted');
        }),
        vscode.window.tabGroups.onDidChangeTabs(() => {
            scheduleBrowserTabStateWrite('tab model changed');
        }),
        vscode.window.tabGroups.onDidChangeTabGroups(() => {
            scheduleBrowserTabStateWrite('tab groups changed');
        }),
    );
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
        buildVisibleDebugEntriesSummary,
        containsAndroidDeviceReadyMarker,
        execFileAsync,
        probeAdbServerEndpoint,
        runAndroidAdbBridgePreflight,
        runInstallBuiltApp,
        shouldFallBackToBridgedAndroidInstall,
        createDebugEntryCatalogResult,
        createDebugEntryMetadata,
        createWorkspaceFolderSnapshot,
        getDebugEntryPresentation,
        getDuplicateDebugEntryNames,
        getVisibleDebugConfigurationDocument,
        getVisibleDebugEntries,
        normalizeDebugConfigurationName,
        compareExtensionVersions,
        isEndpointProbeAllowed,
        createBrowserTabStateDocument,
        getHostControlExtensionSourceMetadata,
        buildHostControlVsixCandidatePaths
    },
    } : {}),
};
