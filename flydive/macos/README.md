# FlyDive macOS Build

This directory contains the FlyDive application build for macOS.

## Expected Files

- `flydive-darwin-x64` - FlyDive macOS executable (Intel 64-bit)
- `flydive-darwin-arm64` - FlyDive macOS executable (Apple Silicon)
- `flydive-darwin-universal` - FlyDive macOS universal binary (if applicable)
- `flydive-macos.dmg` - FlyDive macOS disk image (if applicable)
- `checksums.txt` - SHA256 checksums for verification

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

**Build Pending** - No macOS build host available (development is on Windows).
The Windows build also failed (Rust toolchain issue), so the macOS build should be
attempted after the toolchain is repaired. Use a macOS GitHub Actions runner
(`macos-latest`) via the CI/CD workflow in `.github/workflows/release.yml`.

## Support

For build issues or questions about FlyDive macOS, contact the DXT development team.