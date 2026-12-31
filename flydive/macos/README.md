# FlyDive macOS Build

This directory contains the FlyDive application build for macOS.

## Expected Files

- `flydive-darwin-x64` - FlyDive macOS executable (Intel 64-bit)
- `flydive-darwin-arm64` - FlyDive macOS executable (Apple Silicon)
- `flydive-darwin-universal` - FlyDive macOS universal binary (if applicable)
- `flydive-macos.dmg` - FlyDive macOS disk image (if applicable)
- `checksums.txt` - SHA256 checksums for verification

## Build Instructions

To build the FlyDive application for macOS:

1. Locate the FlyDive project source code
2. Build the application using the appropriate build system (e.g., Electron, Tauri, Xcode)
3. Copy the generated executable/package to this directory
4. Generate checksums: `shasum -a 256 flydive-darwin-x64 > checksums.txt`
5. Commit and push to trigger the CI/CD pipeline

## Current Status

**Build Pending** - The FlyDive macOS build has not been located yet.

## Support

For build issues or questions about FlyDive macOS, contact the DXT development team.