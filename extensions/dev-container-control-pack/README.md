# Dev Container Control Pack

`Dev Container Control Pack` is an [Extension Pack](https://code.visualstudio.com/api/references/extension-manifest#_extension-packs): installing it installs its two companion extensions together, so the dev-container host/workspace pair is set up with a single install instead of two.

The pack itself contains no code. It only bundles these extensions:

| Extension | Runs on | Purpose |
|---|---|---|
| `karolis-mauragas.dev-container-host-control` | Local UI host (`ui`) | Host-side worktree picker plus Android emulator/device management commands. |
| `karolis-mauragas.dev-container-workspace-control` | Dev container workspace (`workspace`) | Workspace-side coordination: MCP autostart, integrated browser tab tracking, full-stack debug launches, and routing host work to the host companion. |

Because the pack is classified on the workspace side, VS Code installs the workspace extension inside the dev container and also installs the UI extension locally — the pair lands on opposite sides of the container boundary, as designed. The members are regular, independently managed extensions: update or remove either one on its own from the Extensions view.

## Install

From the Marketplace page for this pack, from the VS Code Extensions view, or from the command line:

```bash
code --install-extension karolis-mauragas.dev-container-control-pack
```

The bundled extensions are resolved from the Marketplace by ID, so they must be published there before the pack can install them; installing the pack by building it locally only works once both members are available on the Marketplace.
