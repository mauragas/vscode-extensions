# Changelog

All notable changes to this project will be documented in this file.

## [0.3.2] - 2026-12-24

- New icon paired with Dev Container Workspace Control: both extensions now share the same dark rounded tile and corner badge — orange with an arrow pointing out to the host here, teal with an arrow pointing into the workspace there — so the companion relationship is visible in the Extensions list. The phone/device glyph is retained.

## [0.3.1] - 2026-12-16

- Security: `androidSdkPath`, `adbPath`, and the new `adb.exposeToLocalNetwork` settings are now machine-scoped (user settings only), so workspace/folder settings can no longer redirect host binary execution; non-string setting values are ignored instead of crashing activation.
- Security: added `devContainerHostControl.adb.exposeToLocalNetwork` (default `true`). When false, adb binds localhost only instead of `-a` all-interfaces; enabling the `-a` bind now logs a warning and shows a one-time notification per activation.
- Security: gate built-app install, log capture, and the dev-container worktree picker on workspace trust; validate AVD names, system images, and manually entered worktree base refs in both interactive and language-model tool flows; escape language-model confirmation values with code blocks.
- Hardened process execution: commands now run via spawn with process-tree kill on timeout/output-cap overflow (joining the existing argument-array, no-shell handling); deduplicated the detached emulator spawn.
- Privacy/security: the temporary APK is written into a private `mkdtemp` directory with `0600` permissions instead of a predictable shared-tmpdir name; logcat snapshots now carry a sensitivity note (full logcat may contain tokens/PII — do not commit or share unredacted).
- Packaging: include `CHANGELOG.md` in the VSIX, added keywords/homepage/bugs metadata and a distinct icon, pinned the packaging Node version.

## [0.3.0]

- Initial release in this extensions repository as `karolis-mauragas.dev-container-host-control`.
- Host-side companion for dev-container workflows: Git worktree picker plus Android emulator and device management.
- The dev-container worktree picker requires a `.devcontainer/devcontainer.json` configuration.
