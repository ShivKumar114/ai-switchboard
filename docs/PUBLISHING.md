# Publishing

Start with GitHub Releases. Add the marketplaces once a few people have used it.

## GitHub (first)
```
git init && git add -A && git commit -m "AI Switchboard 1.2.0"
git branch -M main
git remote add origin https://github.com/ShivKumar114/ai-switchboard.git
git push -u origin main
git tag v1.2.0 && git push origin v1.2.0
```
The Release workflow builds the `.vsix` and the Chrome zip and attaches them to the release. In the repository settings turn on **Private vulnerability reporting**.

## VS Code Marketplace
1. Create an organisation at `dev.azure.com` and a Personal Access Token with scope **Marketplace → Manage**.
2. Create the publisher `shivkumar114` at `marketplace.visualstudio.com/manage` (it must match `publisher` in `vscode/package.json`).
3. `npm install -g @vscode/vsce`, then in `vscode/`: `vsce login shivkumar114` and `vsce publish`.

## Open VSX (Cursor, Windsurf, VSCodium)
1. Sign in at `open-vsx.org` with GitHub, sign the Eclipse Publisher Agreement, and create an access token.
2. `npm install -g ovsx`, then `ovsx create-namespace shivkumar114 -p TOKEN` and `ovsx publish ai-switchboard-1.2.0.vsix -p TOKEN`.

These steps are from memory of each service; check their current documentation before you start.

## Chrome
The companion is installed with **Load unpacked** from the release zip. A Chrome Web Store listing costs a one-time fee and is reviewed; browser control and website permissions may get extra review.
