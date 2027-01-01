# Releasing

1. Bump `version` in `vscode/package.json` and `VERSION` in `vscode/src/host.js` (and `chrome/manifest.json` + `SB_VERSION` in `chrome/bg/config.js` if the companion changed).
2. Add a `## <version>` section at the top of `vscode/CHANGELOG.md`.
3. `npm run verify` (the repo test fails if the versions disagree).
4. Commit, then tag: `git tag v<version> && git push --tags`. The *Release* workflow builds `dist/` and attaches the `.vsix` and `switchboard-bridge.zip` to a GitHub release.
5. Optional: publish the `.vsix` to the VS Code Marketplace (`vsce publish`) and Open VSX (`ovsx publish`). Both need a publisher account and token; set `publisher` in `vscode/package.json` to yours and add `repository`, `bugs` and `homepage` fields first. The Chrome companion is loaded unpacked unless you publish it to a browser store.
