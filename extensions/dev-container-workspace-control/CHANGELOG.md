# Changelog

All notable changes to this project will be documented in this file.

## [0.2.3] - 2026-12-24

- New icon paired with Dev Container Host Control: both extensions now share the same dark rounded tile and corner badge — teal with an arrow pointing into the workspace here, orange with an arrow pointing out to the host there — so the companion relationship is visible in the Extensions list. The `W` glyph with yellow peak dots is retained.

## [0.2.2] - 2026-12-24

- Renamed the extension from `workspace-control` to `dev-container-workspace-control` (display name "Dev Container Workspace Control") because the name `workspace-control` already exists on the Visual Studio Marketplace under another publisher. Command IDs (`workspaceControl.*`), settings (`workspaceControl.*`), language-model tool names, and the `workspace-android`/`workspace-browser` task types are unchanged, so consuming workspaces do not need to update their settings or tasks.
- The Marketplace publisher is `karolis-mauragas`, matching the publishing account; the extension ID is `karolis-mauragas.dev-container-workspace-control` and the host companion ID is `karolis-mauragas.dev-container-host-control`.

## [0.2.1] - 2026-12-16

- Hardened host-companion auto-install: automatic installs now require user confirmation, never downgrade the installed companion (real version comparison instead of string equality), and fail with packaging guidance when the VSIX is missing. The explicit `install: Android Host Control companion` task remains the consent for a forced reinstall.
- Resolve the host companion VSIX next to the manifest that supplied its version (consuming repo `.devcontainer/dist/`, the companion extension folder, or the vscode-extensions repo root) instead of assuming `.devcontainer/dist/` when the manifest comes from a sibling `vscode-extensions` checkout.
- Gate host-routed Android workflows (emulator start, built-app install, log capture, companion install) on workspace trust.
- Block endpoint probes against link-local/cloud-metadata addresses and URLs with credentials, cap fetched endpoint bodies at 1 MiB, and skip network probes entirely for untrusted workspaces.
- Privacy: persist only browser tabs matching the tracked dashboard/web targets in `browser-tabs.json` instead of every open editor tab.
- Packaging: ship only `extension.js`, `README.md`, `CHANGELOG.md`, `LICENSE`, and `media/icon.png` in the VSIX; added keywords/homepage/bugs metadata and a distinct icon.

## [0.2.0]

- Initial release in this extensions repository as `karolis-mauragas.workspace-control`.
- Coordinates MCP autostart, integrated browser tab tracking, and full-stack debug launches inside dev containers.
- Routes Android host work to the `karolis-mauragas.dev-container-host-control` companion through the `workspace-android` custom task provider.
- Android ensure-probe environment variables use the `WORKSPACE_ANDROID_*` prefix.
- Expected full-stack launch configuration names are prefixed with `Workspace:` instead of a stack-specific name; consuming workspaces must rename their `.vscode/launch.json` entries accordingly.
