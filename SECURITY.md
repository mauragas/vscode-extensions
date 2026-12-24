# Security Policy

This repository contains VS Code extensions, including [Git Branches Panel](https://marketplace.visualstudio.com/items?itemName=karolis-mauragas.git-branches-panel), Dev Container Workspace Control, Dev Container Host Control, and the Dev Container Control Pack (a manifest-only extension pack with no runtime code).

Dev Container Workspace Control is distributed by copying it into a consuming workspace's dev container, and Dev Container Host Control is distributed as a locally packaged `.vsix` (see each extension's README); neither is published on the Visual Studio Marketplace yet — manual Trusted Publishing (OIDC) via `.github/workflows/publish.yml` is set up but no Marketplace release has been cut. Both cross a trust boundary by design — Dev Container Workspace Control runs inside a dev container and Dev Container Host Control executes host tools (Git, `adb`, the Android emulator/`avdmanager`, the `devcontainer` CLI) on the local machine — so please read the Security and privacy notes in each extension's README before installing them.

## Supported Versions

Only the latest version of each extension (Marketplace release, or latest `main`/packaged build for the locally distributed extensions) is supported. Please update before reporting an issue.

## Reporting a Vulnerability

Please do not open a public GitHub issue for security vulnerabilities.

Instead, report it privately via [GitHub Security Advisories](https://github.com/mauragas/vscode-extensions/security/advisories/new). Include what the issue is, how to reproduce it, and which extension/version is affected.

This is a personal, open-source project maintained on a best-effort basis. There is no guaranteed response time or SLA, but reports are taken seriously and fixes are released as new Marketplace versions as soon as reasonably possible.

## License

This project is provided under the [MIT License](https://github.com/mauragas/vscode-extensions/blob/main/LICENSE), without warranty of any kind.
