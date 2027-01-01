# FlyDive macOS Build

This directory contains the FlyDive application build for macOS.

## Files

| File | Size | Description |
|------|------|-------------|
| `flyDive_0.1.1_aarch64.dmg` | 2.7 MB | macOS disk image (Apple Silicon) |
| `flydive-widget` | 6.3 MB | Standalone macOS binary |

Version: **0.1.1** | Product: flyDive | Identifier: com.flydive.widget

## Install

```bash
# Open the DMG and drag FlyDive to Applications
open flyDive_0.1.1_aarch64.dmg
```

> Note: the build is unsigned. On first launch, right-click the app and choose
> Open, or run `xattr -dr com.apple.quarantine /Applications/FlyDive.app`.

## Build Instructions (Tauri)

FlyDive is a Tauri desktop app (React frontend + Rust backend).

Source: `D:\DXT-Projects\dxtcli\plugins\flyDive\apps\tauri-widget`
Version: 0.1.1 | Product: flyDive | Identifier: com.flydive.widget

### Prerequisites (on a macOS build host)
1. Rust toolchain: `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`
2. Node.js 18+ and npm
3. Tauri CLI: `npm install -g @tauri-apps/cli`
4. Xcode Command Line Tools: `xcode-select --install`

### Build Steps
```bash
cd <path-to>/flyDive/apps/tauri-widget
npm install
npm run build          # builds frontend (tsc && vite build)
npx tauri build        # produces .app bundle + .dmg
```

Output: `src-tauri/target/release/bundle/macos/` and `.../dmg/`

### Publish Steps
1. Copy the .dmg to this directory as `flydive-macos.dmg`
2. For universal binary: `npx tauri build --target universal-apple-darwin`
3. Generate checksums: `shasum -a 256 flydive-macos.dmg > checksums.txt`
4. Commit and push to trigger the CI/CD pipeline

## Current Status

**BUILT** — v0.1.1 artifacts built by the GitHub Actions workflow
(`.github/workflows/flydive-build.yml`) on a `macos-latest` runner and
published to the `v0.1.1` release.

## Support

For build issues or questions about FlyDive macOS, contact the DXT development team.