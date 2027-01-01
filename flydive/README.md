# FlyDive Application

This directory contains the FlyDive application builds for all supported platforms.

## Directory Structure

```
flydive/
├── windows/     # Windows builds (exe, msi)
├── linux/       # Linux builds (executable, AppImage, deb)
├── macos/       # macOS builds (darwin-x64, darwin-arm64, dmg)
├── android/     # Android builds (apk, aab)
└── README.md    # This file
```

## Current Status

**Windows: BUILT** - `flydive/release/platforms/windows/flydive-windows-x64.exe` (11.4 MB, v0.1.1) is committed.
**Linux / macOS: PENDING** - built automatically by the `flydive-build.yml` GitHub Actions
workflow on ubuntu-latest / macos-latest runners (see `.github/workflows/flydive-build.yml`).

FlyDive is a Tauri app (source: `D:\DXT-Projects\dxtcli\plugins\flyDive\apps\tauri-widget`, v0.1.1).
Each platform directory contains detailed build instructions.

## Platform-Specific Directories

Each platform directory contains:
- Platform-specific README with build instructions
- Expected file formats and naming conventions
- Checksum generation commands

## Future Releases

Once the FlyDive builds are available, they will be placed in their respective platform directories and automatically uploaded to GitHub Releases via the CI/CD pipeline.

## Build Instructions

To build the FlyDive application for a specific platform:

1. Navigate to the platform directory (windows/, linux/, macos/, or android/)
2. Read the platform-specific README for build instructions
3. Build the application using the appropriate build system
4. Copy the generated files to the platform directory
5. Generate checksums as described in the platform README
6. Commit and push to trigger the CI/CD pipeline

## Support

For build issues or questions about FlyDive, contact the DXT development team.