# Workspace Control

`Workspace Control` is the workspace-side extension that coordinates the Workspace developer experience inside VS Code. It starts approved MCP servers, tracks integrated browser tabs, writes runtime-state snapshots, launches the full stack, and hands Android-only work over to the host-side companion extension when the dev container cannot perform that work itself.

## Where this extension runs

- **Extension kind:** `workspace`
- **Shows up in Extensions:** `Dev Container / Installed`
- **Synced by:** the consuming workspace's dev container lifecycle scripts, which copy this folder into the remote extension host
- **Talks to:** the `karolis-mauragas.dev-container-host-control` UI extension on the **Local VS Code host** when a workflow must cross the dev-container boundary

The consuming workspace copies this extension into the remote extension host during its dev container lifecycle, so the installed extension details follow the container lifecycle.

## What it owns

- MCP autostart for the approved workspace servers
- Integrated browser tab discovery and reuse decisions
- Full-stack launch commands and Copilot-discoverable tools
- Runtime-state snapshots in `.vscode/.runtime-state/`
- The `workspace-android` custom task provider that routes Android host work to the companion extension running outside the container

## Architecture boundary

```mermaid
flowchart LR
  subgraph Remote["Dev Container / Installed"]
    WorkspaceExtension["karolis-mauragas.workspace-control<br/>workspace extension"]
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

- `karolis-mauragas.workspace-control` lives with the remote workspace in the dev container.
- It can launch debug configurations and inspect workspace state directly.
- When an operation must happen outside the dev container, it routes the call to the host-side `karolis-mauragas.dev-container-host-control` extension.
- Integrated browser tabs stay on the Local VS Code host, but their state is written into `.vscode/.runtime-state/browser-tabs.json` for reuse decisions.

## Startup automation flow

```mermaid
sequenceDiagram
  participant VSCode as VS Code startup
  participant WorkspaceExtension as karolis-mauragas.workspace-control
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
  participant WorkspaceExtension as karolis-mauragas.workspace-control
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

| Command                                           | Purpose                                                                                       |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `Workspace Control: Start Exact Debug Entry…`              | Start a visible VS Code debug entry by exact name using the same launch path as Run and Debug |
| `Workspace Control: Start Full Stack`                      | Launch the standard full-stack debug flow                                                     |
| `Workspace Control: Start Full Stack (Reuse Browser Tabs)` | Launch while preserving already-open integrated browser tabs                                  |
| `Workspace Control: Open Existing Full Stack Browser Tabs` | Open the dashboard and web tabs without starting a new full-stack launch                                |
| `Workspace Control: Start Full Stack + Android`            | Launch the full stack and ask the host-side Android companion to start an emulator if needed  |
| `Workspace Control: Install Built Android App`             | Ask the host-side Android companion to install and launch the current built APK               |

`Workspace Control: Start Exact Debug Entry…` is the click-parity surface: it resolves a visible debug entry from the workspace `launch` settings and starts that exact named entry through VS Code's debug service without any extra health checks or rerouting.

The full-stack commands remain status-aware helpers: if the stack is already healthy, they reopen missing integrated browser tabs or return a no-op success instead of launching a duplicate full-stack session. Use them for workspace-managed orchestration convenience, not when you need the exact behavior of clicking a Run and Debug entry.

The `workspace-android` task provider also now routes a host-side Android log snapshot workflow. The workspace task is:

```text
Tasks: Run Task → logs: Android app (host)
```

That task asks the host companion to capture `adb logcat` output on the host, save the snapshot into `.vscode/.runtime-state/android-logcat.txt`, and open the artifact in VS Code for crash investigation.

## Copilot-discoverable tools

| Tool name                                        | Purpose                                                         |
| ------------------------------------------------ | --------------------------------------------------------------- |
| `get_workspace_debug_entries`                     | Read the visible VS Code debug entry names from launch settings |
| `get_workspace_full_stack_status`                 | Read current readiness and integrated-browser tab state         |
| `start_workspace_named_debug_entry`               | Start an exact visible VS Code debug entry by name              |
| `start_workspace_full_stack`                      | Start the standard full-stack launch flow                       |
| `start_workspace_full_stack_reusing_browser_tabs` | Start the full stack while preserving existing browser tabs     |
| `open_workspace_full_stack_browser_tabs`          | Reopen the browser tabs for an already-running stack            |

`start_workspace_named_debug_entry` is the Copilot tool for exact parity with selecting a visible debug entry in Run and Debug. The existing full-stack tools remain smart workspace-managed helpers that can reuse a healthy stack or reopen browser tabs instead of launching a duplicate full-stack session.

## Settings contributed by this extension

| Setting                                                | Purpose                                                  |
| ------------------------------------------------------ | -------------------------------------------------------- |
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

These files let the extension — and Copilot tools that inspect them — decide whether the stack is healthy, whether browser tabs already exist, which workspace-managed launch workflow is already active, which host adb bridge was reachable for Android workflows, and which launch path makes the most sense.

## If the README still does not show up

If the extension details pane still shows stale content after a pull or rebuild:

1. let the dev container finish its lifecycle sync,
2. reload the VS Code window,
3. open the extension again under `Dev Container / Installed`.

This extension is not installed from a VSIX on the local machine — the consuming workspace copies it directly into the remote extension host for the current dev container.
