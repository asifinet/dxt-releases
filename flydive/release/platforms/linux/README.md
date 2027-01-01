# FlyDive Linux Build

This directory contains the FlyDive application build for Linux.

## Files

| File | Size | Description |
|------|------|-------------|
| `flyDive_0.1.1_amd64.AppImage` | 82.7 MB | AppImage (portable, no install needed) |
| `flyDive_0.1.1_amd64.deb` | 3.1 MB | Debian/Ubuntu package |
| `flydive-widget` | 7.3 MB | Standalone Linux binary |

Version: **0.1.1** | Product: flyDive | Identifier: com.flydive.widget

## Install

```bash
# AppImage (portable)
chmod +x flyDive_0.1.1_amd64.AppImage
./flyDive_0.1.1_amd64.AppImage

# Debian/Ubuntu
sudo dpkg -i flyDive_0.1.1_amd64.deb
```

## Build Instructions (Tauri)

FlyDive is a Tauri desktop app (React frontend + Rust backend).

Source: `D:\DXT-Projects\dxtcli\plugins\flyDive\apps\tauri-widget`
Version: 0.1.1 | Product: flyDive | Identifier: com.flydive.widget

### Prerequisites (on a Linux build host)
1. Rust toolchain: `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`
2. Node.js 18+ and npm
3. Tauri CLI: `npm install -g @tauri-apps/cli`
4. System deps: `sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev`

### Build Steps
```bash
cd <path-to>/flyDive/apps/tauri-widget
npm install
npm run build          # builds frontend (tsc && vite build)
npx tauri build        # produces AppImage + deb
```

Output: `src-tauri/target/release/bundle/appimage/` and `.../deb/`

### Publish Steps
1. Copy the AppImage/deb to this directory as `flydive-linux-x64.AppImage` / `flydive-linux-x64.deb`
2. Generate checksums: `sha256sum flydive-linux-x64.AppImage > checksums.txt`
3. Commit and push to trigger the CI/CD pipeline

## Current Status

**BUILT** — v0.1.1 artifacts built by the GitHub Actions workflow
(`.github/workflows/flydive-build.yml`) on an `ubuntu-latest` runner and
published to the `v0.1.1` release.

## Support

For build issues or questions about FlyDive Linux, contact the DXT development team.