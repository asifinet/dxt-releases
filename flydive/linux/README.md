# FlyDive Linux Build

This directory contains the FlyDive application build for Linux.

## Expected Files

- `flydive-linux-x64` - FlyDive Linux executable (64-bit)
- `flydive-linux-x64.AppImage` - FlyDive Linux AppImage (if applicable)
- `flydive-linux-x64.deb` - FlyDive Debian package (if applicable)
- `checksums.txt` - SHA256 checksums for verification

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

**Build Pending** - No Linux build host available yet. The Windows build also
failed (Rust toolchain issue), so the Linux build should be attempted after the
toolchain is repaired. Use the GitHub Actions workflow (`.github/workflows/release.yml`)
to build on an ubuntu-latest runner once binaries are committed.

## Support

For build issues or questions about FlyDive Linux, contact the DXT development team.