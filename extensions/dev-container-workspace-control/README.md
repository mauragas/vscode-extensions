# Dev Container Workspace Control

`Dev Container Workspace Control` is the workspace-side extension that coordinates the Workspace developer experience inside VS Code. It starts approved MCP servers, tracks integrated browser tabs, writes runtime-state snapshots, launches the full stack, and hands Android-only work over to the host-side companion extension when the dev container cannot perform that work itself.

## Where this extension runs

- **Extension kind:** `workspace`
- **Shows up in Extensions:** `Dev Container / Installed`
- **Synced by:** the consuming workspace's dev container lifecycle scripts, which copy this folder into the remote extension host
- **Talks to:** the `karolis-mauragas.dev-container-host-control` UI extension on the **Local VS Code host** when a workflow must cross the dev-container boundary

The consuming workspace copies this extension into the remote extension host during its dev container lifecycle, so the installed extension details follow the container lifecycle. When installing from the Marketplace instead, this extension and its host companion can be installed together through the `Dev Container Control Pack` extension pack (`karolis-mauragas.dev-container-control-pack`), which resolves both members from the Marketplace by ID (the UI companion lands on the local host, this extension inside the container).

Only the primary (first) workspace folder is used; multi-root workspaces are not supported.

## What it owns

- MCP autostart for the approved workspace servers
- Integrated browser tab discovery and reuse decisions
- Full-stack launch commands and language-model tools
- Runtime-state snapshots in `.vscode/.runtime-state/`
- The `workspace-android` custom task provider that routes Android host work to the companion extension running outside the container

## Architecture boundary

```mermaid
flowchart LR
  subgraph Remote["Dev Container / Installed"]
    WorkspaceExtension["karolis-mauragas.dev-container-workspace-control<br/>workspace extension"]
    RuntimeState[".vscode/.runtime-state<br/>full-stack.json<br/>browser-tabs.json<br/>workspace-managed-launches/"]
    Launches["Debug launch commands<br/>Full Stack / Reuse Tabs / Android"]
    AndroidTask["workspace-android<br/>CustomExecution task provider"]
    McpAutostart["MCP autostart<br/>approved servers"]
  end

  subgraph Local["Local VS Code host"]
    HostExtension["karolis-mauragas.dev-container-host-control<br/>ui extension"]
    BrowserTabs["Integrated browser tabs"]
  end

  WorkspaceExtension --> RuntimeState
  WorkspaceExtension --> Launches
  WorkspaceExtension --> AndroidTask
  WorkspaceExtension --> McpAutostart
  Launches --> BrowserTabs
  AndroidTask --> HostExtension
```

In plain English:

- `karolis-mauragas.dev-container-workspace-control` lives with the remote workspace in the dev container.
- It can launch debug configurations and inspect workspace state directly.
- When an operation must happen outside the dev container, it routes the call to the host-side `karolis-mauragas.dev-container-host-control` extension.
- Integrated browser tabs stay on the Local VS Code host, but their state is written into `.vscode/.runtime-state/browser-tabs.json` for reuse decisions.

## Startup automation flow

```mermaid
sequenceDiagram
  participant VSCode as VS Code startup
  participant WorkspaceExtension as karolis-mauragas.dev-container-workspace-control
  participant Mcp as MCP servers
  participant RuntimeState as .vscode/.runtime-state
  participant Launches as Debug configurations

  VSCode->>WorkspaceExtension: onStartupFinished
  alt Workspace is trusted
    WorkspaceExtension->>Mcp: start approved servers
    WorkspaceExtension->>RuntimeState: read / refresh full-stack state
    WorkspaceExtension->>RuntimeState: write browser tab snapshot
    alt Auto launch enabled and stack not healthy
      WorkspaceExtension->>Launches: start "🚀 Workspace: Full Stack"
    else Stack healthy but tabs missing
      WorkspaceExtension->>Launches: open integrated browser tabs
    end
  end
```

This is why the extension waits for startup and workspace trust before it does anything interesting: it needs the trusted workspace, the tab model, and the MCP surface to be ready first.

## Android handoff to the Local VS Code host

```mermaid
sequenceDiagram
  participant Task as preLaunchTask / workspace-android
  participant WorkspaceExtension as karolis-mauragas.dev-container-workspace-control
  participant HostExtension as karolis-mauragas.dev-container-host-control
  participant AndroidHost as Host adb + emulator

  Task->>WorkspaceExtension: startEmulatorIfNeeded
  WorkspaceExtension->>HostExtension: execute host-side command
  HostExtension->>AndroidHost: start emulator if needed
  HostExtension->>AndroidHost: adb -a start-server
  AndroidHost-->>HostExtension: emulator visible in adb
  HostExtension-->>WorkspaceExtension: ready
  WorkspaceExtension-->>Task: continue debug launch
```

Why this indirection exists:

- the dev container can build and deploy Android bits,
- but the emulator and host `adb` server must run outside the container,
- so the workspace extension uses a custom task provider to ask the host-side extension to do the host-only work.

For the advanced launch below, the workspace extension also persists the chosen host adb bridge into `.vscode/.runtime-state/android-adb.json` so the consuming stack can reuse the same bridge for the dashboard-managed Android resource:

```text
🚀📱 Workspace: Full Stack + Android (with Dev Tunnel logs)
```

## Commands contributed by this extension

| Command                                                    | Purpose                                                                                       |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `Dev Container Workspace Control: Start Exact Debug Entry…`              | Start a visible VS Code debug entry by exact name using the same launch path as Run and Debug |
| `Dev Container Workspace Control: Start Full Stack`                      | Launch the standard full-stack debug flow                                                     |
| `Dev Container Workspace Control: Start Full Stack (Reuse Browser Tabs)` | Launch while preserving already-open integrated browser tabs                                  |
| `Dev Container Workspace Control: Open Existing Full Stack Browser Tabs` | Open the dashboard and web tabs without starting a new full-stack launch                      |
| `Dev Container Workspace Control: Start Full Stack + Android`            | Launch the full stack and ask the host-side Android companion to start an emulator if needed  |
| `Dev Container Workspace Control: Install Built Android App`             | Ask the host-side Android companion to install and launch the current built APK               |
| `Dev Container Workspace Control: Capture Android App Logs`              | Ask the host-side Android companion to capture an `adb logcat` snapshot for the current app   |

`Dev Container Workspace Control: Start Exact Debug Entry…` is the click-parity surface: it resolves a visible debug entry from the workspace `launch` settings and starts that exact named entry through VS Code's debug service without any extra health checks or rerouting.

The full-stack commands remain status-aware helpers: if the stack is already healthy, they reopen missing integrated browser tabs or return a no-op success instead of launching a duplicate full-stack session. Use them for workspace-managed orchestration convenience, not when you need the exact behavior of clicking a Run and Debug entry.

The `workspace-android` task provider also now routes a host-side Android log snapshot workflow. The workspace task is:

```text
Tasks: Run Task → logs: Android app (host)
```

That task asks the host companion to capture `adb logcat` output on the host, save the snapshot into `.vscode/.runtime-state/android-logcat.txt`, and open the artifact in VS Code for crash investigation.

## Language-model tools

| Tool name                                         | Purpose                                                         |
| ------------------------------------------------- | --------------------------------------------------------------- |
| `get_workspace_debug_entries`                     | Read the visible VS Code debug entry names from launch settings |
| `get_workspace_full_stack_status`                 | Read current readiness and integrated-browser tab state         |
| `start_workspace_named_debug_entry`               | Start an exact visible VS Code debug entry by name              |
| `start_workspace_full_stack`                      | Start the standard full-stack launch flow                       |
| `start_workspace_full_stack_reusing_browser_tabs` | Start the full stack while preserving existing browser tabs     |
| `open_workspace_full_stack_browser_tabs`          | Reopen the browser tabs for an already-running stack            |

`start_workspace_named_debug_entry` is the language-model tool for exact parity with selecting a visible debug entry in Run and Debug. The existing full-stack tools remain smart workspace-managed helpers that can reuse a healthy stack or reopen browser tabs instead of launching a duplicate full-stack session.

## Settings contributed by this extension

| Setting                                          | Purpose                                                  |
| ------------------------------------------------ | -------------------------------------------------------- |
| `workspaceControl.autoLaunch.fullStackOnStartup` | Opt-in startup launch for trusted dev-container sessions |
| `workspaceControl.mcpAutostart.servers`          | Allowlist of MCP servers to start automatically          |

## Default launch configuration names and addresses

The full-stack commands start these debug configurations from the consuming workspace's `.vscode/launch.json`, so the names must exist there:

- `🚀 Workspace: Full Stack`
- `🚀 Workspace: Full Stack (reuse browser tabs)`
- `🚀📱 Workspace: Full Stack + Android`
- `🌐 Workspace Dashboard (integrated browser)`
- `🌐 Workspace Web (integrated browser)`
- `🌐 Workspace Web (reuse integrated browser tab)`
- `🌐 Full Stack: Open Existing Stack`

When no runtime state is recorded, the dashboard is probed at `http://localhost:15077` and the web app at `http://localhost:5258`; recorded addresses in `.vscode/.runtime-state/full-stack.json` (`dashboardAddress`, `webApplicationAddress`, `webHealthAddress`) take precedence.

## Files this extension writes

- `.vscode/.runtime-state/full-stack.json`
- `.vscode/.runtime-state/browser-tabs.json`
- `.vscode/.runtime-state/workspace-managed-launches/`
- `.vscode/.runtime-state/android-adb.json`

These files let the extension — and language-model tools that inspect them — decide whether the stack is healthy, whether browser tabs already exist, which workspace-managed launch workflow is already active, which host adb bridge was reachable for Android workflows, and which launch path makes the most sense.

Only browser tabs matching the tracked dashboard/web targets are persisted in `browser-tabs.json` — unrelated editor tabs are inspected in memory for matching but not written out. Even so, treat `.vscode/.runtime-state/` as generated local state and git-ignore it in the consuming workspace:

```gitignore
.vscode/.runtime-state/
```

### How the host companion is found and installed

Consuming repositories do not vendor the extensions. When a workflow needs the host companion, this extension resolves its `package.json` in order:

1. `../vscode-extensions/extensions/dev-container-host-control/package.json` — a sibling checkout of this repository next to the consuming repository
2. `.devcontainer/vscode-extensions/extensions/dev-container-host-control/package.json` — the legacy in-repo vendored layout

The version read from that manifest selects the VSIX file name. `vsce package` writes it as `dev-container-host-control-<version>.vsix` next to the companion extension; a consuming dev container lifecycle may copy it into `.devcontainer/dist/`, sometimes renamed with the publisher prefix (`karolis-mauragas.dev-container-host-control-<version>.vsix`). This extension searches `.devcontainer/dist/` first, then next to the companion's own `package.json`, then in the vscode-extensions repo root — accepting both file names in each location. All locations must therefore agree on the version — keep the packaged VSIX in sync with the sibling checkout you develop against.

Installing or updating the companion replaces executable code on the local VS Code host, so automatic flows ask for confirmation first and never downgrade an installed newer version; if the VSIX is missing, the flow reports how to package it instead of failing obscurely. The explicit `install: Android Host Control companion` task is the deliberate exception: running it is the consent for a forced reinstall of the packaged version.

## Security and privacy

- **Workspace trust is required** for everything that acts on the workspace or the host: MCP autostart, startup auto-launch, browser-tab snapshots, debug launches, and all host-routed Android workflows (emulator start, built-app install, log capture, companion install) refuse to run in an untrusted workspace. Auto-launch additionally requires running in a dev container and the opt-in `workspaceControl.autoLaunch.fullStackOnStartup` setting (default off).
- **The consuming workspace's own scripts run as workspace code.** The container-side Android paths execute `scripts/agent/ensure-android-emulator.sh` and `scripts/agent/install-android-app-via-bridge.sh` from the consuming repository (with argument arrays, never a shell string). Only use this extension in dev containers whose scripts you trust — the same trust you already extend to its `tasks.json`/`launch.json`.
- **Endpoint probes are bounded.** Full-stack addresses are read from `.vscode/.runtime-state/full-stack.json`, so probes refuse URLs with credentials and link-local/cloud-metadata destinations (`169.254.0.0/16`, `100.64.0.0/10`, `metadata.google.internal`, IPv6 `fe80::/10` and `fd00:ec2::254`, unspecified/multicast/reserved ranges), additionally DNS-checks resolved addresses against the same policy, fetched landing-page bodies are capped at 1 MiB, and no network probes happen at all in untrusted workspaces. Loopback and private/docker-gateway addresses remain allowed because the tracked endpoints legitimately live there inside a dev container.
- **State files stay local, but don't commit them.** `browser-tabs.json` contains the labels/URIs of the tracked dashboard/web tabs; `android-adb.json` contains the host adb bridge address; `full-stack.json` contains service addresses. Git-ignore `.vscode/.runtime-state/` (above) — the logcat snapshot written by the host companion can contain sensitive app output (see its README).
- **Language-model tools disclose workspace state to the model.** `get_workspace_full_stack_status` returns runtime-state documents and the tracked browser-tab snapshot, and `get_workspace_debug_entries` returns visible launch configuration names and the workspace path. Invoke them only in workspaces whose state you are comfortable sharing with your language-model provider.
- There is **no telemetry and no network traffic** beyond the localhost/full-stack health probes and the adb bridge described above. Output-channel logs include file paths and launch configuration names.

This extension requires VS Code `^1.111.0`.

## Packaging a `.vsix`

This extension is normally copied into the remote extension host by the consuming workspace's dev container lifecycle (see above), not installed from a VSIX on the local machine. To package it anyway — for testing in a plain VS Code window or a different remote setup — run from the repository root:

```bash
npm run package:dev-container-workspace-control
code --install-extension extensions/dev-container-workspace-control/dev-container-workspace-control-<version>.vsix --force
```

This writes `extensions/dev-container-workspace-control/dev-container-workspace-control-<version>.vsix` (for example `dev-container-workspace-control-0.2.3.vsix` at the time of writing; the file name has no publisher prefix). From this extension folder directly, `npm run package` does the same. `npm run package` at the repository root builds all three extensions' VSIX files.

## If the README still does not show up

If the extension details pane still shows stale content after a pull or rebuild:

1. let the dev container finish its lifecycle sync,
2. reload the VS Code window,
3. open the extension again under `Dev Container / Installed`.

This extension is not installed from a VSIX on the local machine — the consuming workspace copies it directly into the remote extension host for the current dev container.
