# FlyDive Windows Build

This directory contains the FlyDive application build for Windows.

## Expected Files

- `flydive-windows-x64.exe` - FlyDive Windows executable (64-bit)
- `flydive-windows-x64.msi` - FlyDive Windows installer (if applicable)
- `checksums.txt` - SHA256 checksums for verification

## Build Instructions (Tauri)

FlyDive is a Tauri desktop app (React frontend + Rust backend).

Source: `D:\DXT-Projects\dxtcli\plugins\flyDive\apps\tauri-widget`
Version: 0.1.1 | Product: flyDive | Identifier: com.flydive.widget

### Prerequisites
1. Rust toolchain: `rustup install stable && rustup default stable`
2. Node.js 18+ and npm
3. Tauri CLI: `npm install -g @tauri-apps/cli`
4. WebView2 Runtime (preinstalled on Windows 10/11)

### Build Steps
```bash
cd D:\DXT-Projects\dxtcli\plugins\flyDive\apps\tauri-widget
npm install
npm run build          # builds frontend (tsc && vite build)
npx tauri build        # builds the Windows executable
```

Output: `src-tauri\target\release\flyDive.exe` (~10-20 MB)

### Publish Steps
1. Copy `flyDive.exe` to this directory as `flydive-windows-x64.exe`
2. Generate checksums: `certutil -hashfile flydive-windows-x64.exe SHA256 > checksums.txt`
3. Commit and push to trigger the CI/CD pipeline

## Current Status

**Build Pending** - The Windows build failed on 2026-12-31 due to Rust toolchain
issues (cargo compile error, exit code 101) and a frontend build error. The Rust
toolchain reports 1.101.0 installed and rust-std up to date, but the build still
fails. Next steps: run `cargo clean` in `src-tauri`, reinstall the toolchain
(`rustup toolchain uninstall stable && rustup toolchain install stable`), fix the
vite/tsc frontend error, then rebuild.

## Support

For build issues or questions about FlyDive Windows, contact the DXT development team.