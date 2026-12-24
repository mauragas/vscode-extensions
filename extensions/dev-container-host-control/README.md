# Dev Container Host Control

`Dev Container Host Control` is the host-side companion extension for dev-container workflows. It runs on the machine that is hosting the VS Code window and exposes host-only operations that the dev container cannot perform directly, including the pre-container Git worktree picker and Android SDK, emulator, and adb operations.

## Where this extension runs

- **Extension kind:** `ui`
- **Shows up in Extensions:** `Local / Installed`
- **Installed by:** a packaged `.vsix` installed on the local host (see Installation below)
- **Used by:** the local Command Palette for worktree-based dev-container opens, the workspace-side `karolis-mauragas.dev-container-workspace-control` extension, the `workspace-android` custom task flow, and language-model tools that need host Android operations

This extension exists because some workflows must happen before or outside the dev container. It operates on the primary (first) workspace folder; multi-root workspaces are not supported for the worktree picker or the Android build-metadata flows. Host Git worktree creation must happen against the host checkout before VS Code opens the selected folder in a container. Android emulator and host adb operations also need to live outside the container on the Local VS Code host.

## Boundary between the dev container and the host

```mermaid
flowchart LR
  subgraph Remote["Dev Container / Installed"]
    WorkspaceExtension["karolis-mauragas.dev-container-workspace-control<br/>workspace extension"]
    ContainerTask["workspace-android task<br/>and language-model tools"]
    ContainerAdb["Container adb client"]
  end

  subgraph Local["Local / Installed"]
    HostExtension["karolis-mauragas.dev-container-host-control<br/>ui extension"]
    HostAdb["Host adb server"]
    Emulator["Android emulator / AVD"]
    SdkTools["Android SDK tools<br/>avdmanager / emulator"]
  end

  ContainerTask --> WorkspaceExtension
  WorkspaceExtension --> HostExtension
  HostExtension --> HostAdb
  HostExtension --> Emulator
  HostExtension --> SdkTools
  ContainerAdb -. "host.docker.internal" .-> HostAdb
```

In plain English:

- the workspace extension runs in the dev container,
- this companion extension runs on the Local VS Code host,
- the companion can create or select host-side Git worktrees before a dev-container workspace opens,
- the companion can start emulators and manage adb because it has direct access to the host Android SDK,
- once the emulator is online, the dev container reaches it through `host.docker.internal` only when the VS Code UI host and Docker host are the same machine. Remote dev containers and Codespaces need a reverse tunnel to `localhost:5037` instead.

## Dev-container worktree picker

Use the host-side picker when you want VS Code to ask which workspace lane to use before the dev container is built or opened. The worktree-focused command is the fastest entry point when you only want to create a new host worktree or open an existing one:

```text
Dev Containers: Prepare New or Existing Worktree for Dev Container
```

The broader workspace command keeps the original **Current checkout** option as well:

```text
Dev Containers: Prepare Dev Container Workspace Folder
```

The command is intentionally host-side:

1. It verifies that the current VS Code window is opened on a local file-backed checkout that contains a `.devcontainer/devcontainer.json` configuration.
2. The worktree-focused command prompts for **New worktree** or **Existing worktree**; the broader workspace command prompts for **Current checkout**, **New worktree**, or **Existing worktree**.
3. For **New worktree**, it asks whether to create a new branch or use an existing local branch.
4. For a new branch, it prompts for branch name, base ref, and target path.
5. It creates the host-side linked worktree with `git worktree add` and filters stale, prunable, or bare worktree metadata from the existing-worktree picker.
6. If the `devcontainer` CLI is installed on the host, it runs `devcontainer up --workspace-folder <selected-folder>` so the container is built or started before the folder opens.
7. It opens the prepared local folder in a new VS Code window. If that window opens locally, use **Dev Containers: Reopen in Container** or **Dev Containers: Open Folder in Container...** from the new window so VS Code attaches to the checked-in `.devcontainer/` configuration.

If the picker you see only lists the folder's built-in Dev Containers configurations, you are in the built-in Dev Containers configuration picker rather than this host companion workflow. Close that picker, install or reinstall the host companion if needed, and run one of the `Dev Containers:` prepare commands from the Command Palette.

If the host does not have the `devcontainer` CLI, the command still opens the selected folder. Use **Dev Containers: Reopen in Container** or **Dev Containers: Open Folder in Container...** from that new window so VS Code builds and attaches to the checked-in `.devcontainer/` configuration.

The picker refuses to run from an already-open remote dev-container workspace because that would create container-local worktrees instead of host-side worktrees.

## Emulator start handoff

```mermaid
sequenceDiagram
  participant Task as preLaunchTask / language-model tool
  participant WorkspaceExtension as karolis-mauragas.dev-container-workspace-control
  participant HostExtension as karolis-mauragas.dev-container-host-control
  participant AndroidHost as Host adb + emulator
  participant DevContainer as Dev container adb client

  Task->>WorkspaceExtension: request Android device
  WorkspaceExtension->>HostExtension: startEmulatorIfNeeded
  HostExtension->>AndroidHost: start emulator or pick existing AVD
  HostExtension->>AndroidHost: adb -a start-server
  AndroidHost-->>HostExtension: device visible in adb
  HostExtension-->>WorkspaceExtension: ready
  DevContainer->>AndroidHost: adb connect via host.docker.internal
```

This is the key interaction to understand:

- the host-side extension boots or selects the emulator,
- it restarts adb with `-a` so the dev container can reach the host adb server (binds all interfaces — see the security note below; disable with `devContainerHostControl.adb.exposeToLocalNetwork: false`),
- the workspace-side task then verifies the adb bridge from inside the dev container before claiming success,
- the dev container then connects to that host-side adb endpoint and continues the build or deploy flow.

The workspace-side bridge check is now a best-effort preflight: it retries the probe a few times and warns if the bridge is still not reachable, but a later workspace Android validation task performs the final adb validation before deploy.

That same host bridge is also what powers the advanced launch:

```text
🚀📱 Workspace: Full Stack + Android (with Dev Tunnel logs)
```

When that launch runs, the workspace extension records the reachable host adb endpoint in `.vscode/.runtime-state/android-adb.json`, and the consuming stack reuses that recorded bridge for the dashboard-managed Android resource. The goal is simple: the Android resource shown in the dashboard should see the same devices that the host companion sees through `adb devices -l`.

If the bridge probe still fails after the host workflow succeeds, the most common causes are:

- the dev container is remote from the local VS Code host,
- the host adb server has rebound to `127.0.0.1` only,
- or Linux Docker is resolving `host.docker.internal` incorrectly and the container must fall back to the Docker host gateway IP.

In a remote setup, create an SSH reverse tunnel to `localhost:5037` on the remote side and rerun the launch.

On local Linux Docker, the container-side scripts probe multiple host candidates in this order:

1. `host.docker.internal`
2. the Docker host gateway derived from the container's default route
3. `localhost` (useful when a reverse tunnel is active)

If the host already shows the emulator in `adb devices -l`, but the dev container still cannot deploy, check that one of those candidates exposes the host adb server on port `5037`.

## Installation

Install this extension on the **host**, not in the remote container shell.

Package the extension from this repository and install the resulting VSIX with the `code` command:

```bash
npm run package:dev-container-host-control
code --install-extension extensions/dev-container-host-control/dev-container-host-control-<version>.vsix --force
```

A consuming workspace can also automate the same steps: its dev container lifecycle can package the VSIX during `postCreateCommand`, and the `karolis-mauragas.dev-container-workspace-control` workspace extension can then install that VSIX through the VS Code API on the **local** host when a workflow asks for the companion. That helper resolves this extension's manifest from a sibling `vscode-extensions` checkout (`../vscode-extensions/extensions/dev-container-host-control/package.json`) first, then the legacy vendored `.devcontainer/vscode-extensions/` layout, and looks for the versioned VSIX in the consuming repo's `.devcontainer/dist/`, next to this extension's `package.json`, and in the vscode-extensions repo root — so the packaged VSIX version must match the sibling checkout. Automatic installs ask the user for confirmation and never downgrade an installed newer version; see the Dev Container Workspace Control README for details.

## What you can do with it

### Command Palette

After installation, search for any of these commands on the Local VS Code host:

| Command                                                              | Purpose                                                                                         |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `Dev Containers: Prepare New or Existing Worktree for Dev Container` | Pick and prepare a new or existing host worktree folder                                         |
| `Dev Containers: Prepare Dev Container Workspace Folder`             | Pick and prepare current checkout, new worktree, or existing worktree                           |
| `Android: Detect Connected Android Devices`                          | Refresh the current adb device list                                                             |
| `Android: List Available AVD Emulators`                              | Show configured Android Virtual Devices                                                         |
| `Android: Start Android Emulator`                                    | Start a chosen AVD, or use a connected physical phone shown in the picker                       |
| `Android: Start Android Emulator if Needed`                          | Reuse any ready connected device (phone or emulator); start an emulator only when none is ready |
| `Android: Install Built Android App`                                 | Install and launch the current built APK through host adb                                       |
| `Android: Capture Android App Logs`                                  | Capture a host-side `adb logcat` snapshot for the app                                           |
| `Android: Create Android Emulator`                                   | Create a new AVD using `avdmanager`                                                             |
| `Android: Refresh Android Status`                                    | Refresh both devices and AVDs                                                                   |

### Activity Bar

After activation, an **Android Control** view appears in the activity bar with:

- connected devices,
- available emulators,
- quick click-to-start access for existing AVDs.

### Language-model tools

| Tool name                    | Purpose                                        |
| ---------------------------- | ---------------------------------------------- |
| `get_android_devices`        | List connected devices via `adb devices -l`    |
| `list_android_avd_emulators` | List configured AVDs                           |
| `start_android_emulator`     | Start a named AVD and wait for it to appear    |
| `create_android_emulator`    | Create a new AVD using `avdmanager create avd` |

## Crash log capture

The host companion can now capture a log snapshot for the currently built Android app without depending on the dev-container adb bridge.

The workspace-side task is:

```text
Tasks: Run Task → logs: Android app (host)
```

That flow:

1. reads `.vscode/.runtime-state/android-build.json` to discover the current Android application ID,
2. runs host-side `adb logcat -d -b main -b system -b crash -v threadtime`,
3. writes the snapshot to `.vscode/.runtime-state/android-logcat.txt`,
4. opens the saved snapshot in VS Code for review.

This is intentionally an on-demand snapshot rather than a long-running stream. It is the smallest reliable first step for investigating app-startup crashes. The snapshot contains the full unfiltered logcat (with a sensitivity header) — git-ignore `.vscode/.runtime-state/` and redact before sharing; see the security note above.

## Host prerequisites

- Android Studio or the Android command-line tools installed on the host
- `adb` available on PATH or under the Android SDK
- the `emulator` package installed on the host
- at least one Android Virtual Device, unless you plan to create one from the extension

If the Android SDK is in a non-standard location, configure it in **user settings** on the local host:

```jsonc
{
  "devContainerHostControl.androidSdkPath": "/path/to/android/sdk",
  "devContainerHostControl.adbPath": "/path/to/adb",
  "devContainerHostControl.adb.exposeToLocalNetwork": true
}
```

`androidSdkPath`, `adbPath`, and `adb.exposeToLocalNetwork` are machine-scoped settings: VS Code only applies them from user/remote settings, never from a workspace's `.vscode/settings.json`. That is deliberate — these values name executables that run on the host, so a cloned repository must not be able to redirect them. Keep them out of workspace settings.

## Security and privacy

- **Host executables come from user settings only.** Because `androidSdkPath`/`adbPath` are machine-scoped, opening an untrusted repository cannot point this extension at an attacker binary. Non-string setting values are ignored rather than crashing activation.
- **Workspace trust gates workspace-driven work.** Installing the built APK, capturing logs, starting/creating emulators (which spawn host binaries; AVD creation uses `avdmanager create avd --force`), and creating/selecting dev-container worktrees (which can run `devcontainer up` against the checkout's configuration) require a trusted workspace. Read-only device listing, AVD listing, and status refresh remain available in Restricted Mode.
- **The `adb -a` bind exposes adb to the local network.** To let a dev container reach the host adb server on port 5037, emulator/install flows restart adb with `adb -a start-server`, which binds **all interfaces**, not just loopback or the Docker bridge. Any device on the same LAN can then connect to the host adb server (including shell/install access) for as long as it stays bound. The extension logs this and shows a one-time warning per activation. Set `"devContainerHostControl.adb.exposeToLocalNetwork": false` in user settings to bind localhost only instead — a remote dev container will then need its own tunnel to `localhost:5037` (see the bridge troubleshooting above).
- **Logcat snapshots are sensitive.** Crash-log capture writes the *full* `adb logcat` output (all apps, plus the device serial) to `.vscode/.runtime-state/android-logcat.txt`, headed by a note to that effect. Logcat routinely contains tokens and personal data — treat the file as sensitive, git-ignore `.vscode/.runtime-state/`, and redact before sharing. The temporary APK copy used for installs lives in a private per-run temp directory (`0600`) and is deleted afterwards.
- **Language-model tools disclose host inventory to the model.** `get_android_devices` and the emulator tools return device serial numbers/models, AVD names, the SDK path, and the `adb` path to the language model. Only invoke them in sessions whose model provider you trust with that inventory.
- All child processes are spawned with argument arrays (never `shell: true`, including the Windows `.bat`/`.cmd` handling), with timeouts and output caps and process-tree cleanup. Output-channel logs include absolute paths, executed command lines, stderr, and device serials — be mindful before pasting them into issues.
- There is **no telemetry and no network traffic** of its own beyond the adb/emulator/devcontainer tooling it invokes.

## If the README still does not show up

If the extension is already installed and the details pane still shows older content:

1. reinstall the current VSIX package,
2. reload the VS Code window,
3. reopen the extension under `Local / Installed`.

Unlike the workspace extension, this extension is delivered as a packaged VSIX, so the local host needs a reinstall to pick up README changes. When installing from the Marketplace instead, this extension and its workspace companion can be installed together through the `Dev Container Control Pack` extension pack (`karolis-mauragas.dev-container-control-pack`), which resolves both members from the Marketplace by ID (this extension on the local host, the workspace companion inside the container).

## If you still see the old extension

If VS Code still opens an older extension entry, reinstall the current VSIX. After reinstalling, the extension details should show:

- **Identifier:** `karolis-mauragas.dev-container-host-control`
- **Display name:** `Dev Container Host Control`

## Updating the companion extension

After editing this extension's `README.md`, `extension.js`, or `package.json`, rebuild and reinstall the VSIX:

```bash
npm run package:dev-container-host-control
code --install-extension extensions/dev-container-host-control/dev-container-host-control-<version>.vsix --force
```
