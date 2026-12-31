# FlyDive Linux Build

This directory contains the FlyDive application build for Linux.

## Expected Files

- `flydive-linux-x64` - FlyDive Linux executable (64-bit)
- `flydive-linux-x64.AppImage` - FlyDive Linux AppImage (if applicable)
- `flydive-linux-x64.deb` - FlyDive Debian package (if applicable)
- `checksums.txt` - SHA256 checksums for verification

## Build Instructions

To build the FlyDive application for Linux:

1. Locate the FlyDive project source code
2. Build the application using the appropriate build system (e.g., Electron, Tauri)
3. Copy the generated executable/package to this directory
4. Generate checksums: `sha256sum flydive-linux-x64 > checksums.txt`
5. Commit and push to trigger the CI/CD pipeline

## Current Status

**Build Pending** - The FlyDive Linux build has not been located yet.

## Support

For build issues or questions about FlyDive Linux, contact the DXT development team.