# Changelog

## 0.2.0

- Initial release in this extensions repository as `karolis-mauragas.workspace-control`.
- Coordinates MCP autostart, integrated browser tab tracking, and full-stack debug launches inside dev containers.
- Routes Android host work to the `karolis-mauragas.dev-container-host-control` companion through the `workspace-android` custom task provider.
- Android ensure-probe environment variables use the `WORKSPACE_ANDROID_*` prefix.
- Expected full-stack launch configuration names are prefixed with `Workspace:` instead of a stack-specific name; consuming workspaces must rename their `.vscode/launch.json` entries accordingly.
