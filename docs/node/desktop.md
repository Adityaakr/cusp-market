# CUSP Node desktop app

A tray app for macOS and Linux (Tauri v2) that wraps `cusp-node`. It does nothing the command line cannot do: each
button runs a `cusp-node` subcommand, so the app and the terminal always agree.

| In the app | Runs |
|---|---|
| Connection status, today's earnings and requests, requests in flight | `cusp-node status --json`, every 5 s in the window and every 10 s in the tray |
| Start / Stop | `cusp-node service start/stop` if the login service is installed, otherwise `cusp-node start` as the app's child process |
| Model picker | `cusp-node engines --json`, then `cusp-node init --engine … --engine-model …`; a running node takes the new model by itself |
| Back up node keys | A folder picker, then `cusp-node backup --out <folder>/cusp-node-backup` |
| Start when I log in | The Tauri autostart plugin (a launch agent on macOS, an XDG autostart entry on Linux), starting hidden in the tray |

Closing the window hides it. **Quit** in the tray menu exits the app. If the app started the node itself, quitting
stops the node too. If the login service runs the node, the node keeps running after you quit.

## Build

```sh
cd node/desktop
npm install
npm run build      # builds the cusp-node sidecar for this machine, then `tauri build`
```

Needs Rust (stable), bun 1.3+, and the `sdk/` and `node/` dependencies (`npm ci --prefix sdk && npm ci --prefix
node`). On Linux, Tauri also needs its system packages (`libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev` and
friends, listed at https://v2.tauri.app/start/prerequisites/).

Output: `node/desktop/src-tauri/target/release/bundle/` (`.app` and `.dmg` on macOS, `.deb` and `.AppImage` on
Linux). The builds are unsigned. macOS asks you to approve the first launch under System Settings, Privacy &
Security. No build is published yet.

## Layout

| Path | What |
|---|---|
| `node/desktop/src-tauri/src/lib.rs` | Tray, menu, status polling, the commands the window calls |
| `node/desktop/ui/` | The window: plain HTML, CSS and JavaScript, styled after `docs/design-system.md` |
| `node/desktop/scripts/sidecar.sh` | Builds `cusp-node` into `src-tauri/binaries/cusp-node-<target triple>` |
| `node/desktop/scripts/make-icon.py` | Draws the app and tray icons (standard library only) |
