# VS Code Extensions

This repository hosts multiple Visual Studio Code extensions in one place. Each extension lives under `extensions/<extension-name>/`, keeps its own Marketplace metadata, and can be built or published independently while sharing root development tooling.

## Extensions

- [`extensions/git-branches-panel`](extensions/git-branches-panel) — tree view for local Git branches with folder grouping, sync status, and quick branch actions.
- [`extensions/dev-container-workspace-control`](extensions/dev-container-workspace-control) — workspace-side automation inside dev containers: MCP autostart, integrated browser tab tracking, and debug launch helpers. Pairs with Dev Container Host Control.
- [`extensions/dev-container-host-control`](extensions/dev-container-host-control) — host-side companion that runs in the local VS Code window: dev-container Git worktree picker plus Android emulator and device management.
- [`extensions/dev-container-control-pack`](extensions/dev-container-control-pack) — extension pack (no code of its own) that installs Dev Container Host Control and Dev Container Workspace Control together.

## Repository layout

- `extensions/` — individual publishable VS Code extensions
- `.vscode/` — shared launch and task configuration for local extension development
- `eslint.config.mjs` — shared lint rules
- `tsconfig.base.json` — shared TypeScript compiler defaults

## Development

### Requirements

- Node.js 18+ for local development
- Node.js 20+ recommended for packaging and publishing
- Visual Studio Code 1.85+ for `git-branches-panel`; `dev-container-workspace-control`, `dev-container-host-control`, and `dev-container-control-pack` require VS Code `^1.111.0` (the helpers use the language-model tool APIs)

### Setup

```bash
npm install
npm run build
npm run lint
npm test
```

Open the repository in VS Code and press `F5` to launch the Extension Development Host. Choose the `git-branches-panel` configuration for that extension, or `Run Dev Container Workspace Control` / `Run Dev Container Host Control` for the helper extensions. Note the host-control worktree picker requires a checkout with `.devcontainer/devcontainer.json` — this repository root is not one — so open a consuming checkout first when exercising that flow.

`dev-container-workspace-control` and `dev-container-host-control` are plain-JavaScript single-file extensions by design (no build step); `git-branches-panel` is TypeScript; `dev-container-control-pack` is a manifest-only extension pack (no entry point) whose test validates its `extensionPack` IDs against the sibling manifests. `npm run lint` runs ESLint for all extensions (TypeScript sources and the plain-JavaScript helpers' `extension.js`/tests, per the root flat config) plus `node --check` syntax checks in the helpers' own scripts.

### Create a `.vsix` package

To create the Marketplace upload file for the current extension, run from the repository root:

```bash
npm run package:git-branches-panel
npm run package:dev-container-workspace-control
npm run package:dev-container-host-control
npm run package:dev-container-control-pack
```

This creates a versioned `.vsix` file inside the respective extension folder (`extensions/<extension-name>/`), named `<extension-name>-<version>.vsix` (for example `dev-container-workspace-control-0.2.3.vsix`, `dev-container-host-control-0.3.2.vsix`, and `dev-container-control-pack-0.1.0.vsix`). Running `npm run package` at the repository root builds all four extensions' VSIX files in one go. Install a packaged file with `code --install-extension extensions/<extension-name>/<extension-name>-<version>.vsix --force`. At the time of writing, `git-branches-panel` is the Marketplace-published extension; `dev-container-workspace-control` is copied into consuming dev containers and `dev-container-host-control` is installed locally from its packaged `.vsix` — see each extension's README for its distribution model. The pack's members are resolved from the Marketplace by ID, so installing a locally packaged pack only installs the members once both are published there. The release workflow creates a GitHub release per extension from its newest changelog version.

### Publishing to the Visual Studio Marketplace

`dev-container-workspace-control` and `dev-container-host-control` are set up to publish with Trusted Publishing (GitHub Actions OIDC, `vsce publish --oidc`) — they are not yet published on the Marketplace; global Azure DevOps PATs are retired on January 27, 2027, so no `VSCE_PAT` secret should be used for them. One-time setup: in the publisher management page (<https://marketplace.visualstudio.com/manage> → publisher `karolis-mauragas` → Trusted Publishing → Create), add a policy with repository owner `mauragas`, repository `vscode-extensions`, workflow `publish.yml`, and no environment. Then run the **Publish** workflow manually (Actions → Publish → Run workflow) and choose the extension(s) to publish; it re-runs lint/tests before publishing. Publish `dev-container-control-pack` only after both companion extensions are available on the Marketplace (the pack resolves them by ID), as a separate workflow run with the pack as the single target — it is deliberately not part of the `both` target.

Publish from a commit on `main` (the `homepage`/`repository.directory` links in each `package.json` point at `main` paths), and expect the automated malware scan and dynamic sandbox check to delay public availability until they pass — see the Security and privacy sections in each extension's README for the runtime behavior the scan will observe (child processes for `adb`/`emulator`/`git`/`devcontainer`, local-VSIX companion install with confirmation, localhost endpoint probes).

## Contributing

Contributions are welcome. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for setup, workflow, and quality checks.

## Support

For bug reports, feature requests, and usage questions, see [`SUPPORT.md`](SUPPORT.md).

## Adding a new extension

1. Create a new folder under `extensions/<extension-name>/`.
2. Add the extension's own `package.json`, `README.md`, `CHANGELOG.md`, `LICENSE`, and `test/`. TypeScript extensions (like `git-branches-panel`) also add `tsconfig.json`, `src/`, and `resources/`; the plain-JavaScript helper extensions (`dev-container-workspace-control`, `dev-container-host-control`) are single-file `extension.js` extensions with no build step.
3. Add root build (if any), lint, test, and launch wiring for the new extension, and a `files` allowlist in its `package.json` so tests/mocks are not shipped in the `.vsix`.
4. Keep publishable assets inside the extension folder so it can be packaged independently.

## License

This repository is licensed under the MIT License. See [`LICENSE`](LICENSE).
