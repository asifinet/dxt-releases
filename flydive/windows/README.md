# FlyDive Windows Build

This directory contains the FlyDive application build for Windows.

## Files

| File | Size | Description |
|------|------|-------------|
| `flydive-windows-x64.exe` | 9.8 MB | FlyDive Windows executable (64-bit, portable) |
| `flyDive_0.1.1_x64-setup.exe` | 2.5 MB | NSIS installer (recommended) |
| `flyDive_0.1.1_x64_en-US.msi` | 3.5 MB | MSI installer (enterprise deployment) |

Version: **0.1.1** | Product: flyDive | Identifier: com.flydive.widget

## Build Instructions (Tauri)

FlyDive is a Tauri desktop app (React frontend + Rust backend).

Source: `D:\DXT-Projects\flydive-build\tauri-widget`
Version: 0.1.1 | Product: flyDive | Identifier: com.flydive.widget

### Prerequisites
1. Rust toolchain: `rustup install stable && rustup default stable`
2. Node.js 18+ and npm
3. Tauri CLI: `npm install -g @tauri-apps/cli`
4. WebView2 Runtime (preinstalled on Windows 10/11)

### Build Steps
```bash
cd D:\DXT-Projects\flydive-build\tauri-widget
npm install
npm run build          # builds frontend (tsc && vite build)
set "CI=false" && npx tauri build   # builds exe + msi + nsis bundles
```

> Note: `CI=false` is required — the Tauri CLI rejects `CI=1` from the shell environment.

Outputs:
- `src-tauri\target\release\flydive-widget.exe`
- `src-tauri\target\release\bundle\msi\flyDive_0.1.1_x64_en-US.msi`
- `src-tauri\target\release\bundle\nsis\flyDive_0.1.1_x64-setup.exe`

### Publish Steps
1. Copy the three artifacts into this directory
2. Generate checksums: `certutil -hashfile <file> SHA256`
3. Commit and push to trigger the CI/CD pipeline

## Current Status

**BUILT** — v0.1.1 artifacts built on 2027-01-01 from
`D:\DXT-Projects\flydive-build\tauri-widget` (`npx tauri build`, release profile).

## Support

For build issues or questions about FlyDive Windows, contact the DXT development team.