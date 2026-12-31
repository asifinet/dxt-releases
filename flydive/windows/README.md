# FlyDive Windows Build

This directory contains the FlyDive application build for Windows.

## Expected Files

- `flydive-windows-x64.exe` - FlyDive Windows executable (64-bit)
- `flydive-windows-x64.msi` - FlyDive Windows installer (if applicable)
- `checksums.txt` - SHA256 checksums for verification

## Build Instructions

To build the FlyDive application for Windows:

1. Locate the FlyDive project source code
2. Build the application using the appropriate build system (e.g., Electron, Tauri, .NET)
3. Copy the generated executable/installer to this directory
4. Generate checksums: `certutil -hashfile flydive-windows-x64.exe SHA256 > checksums.txt`
5. Commit and push to trigger the CI/CD pipeline

## Current Status

**Build Pending** - The FlyDive Windows build has not been located yet.

## Support

For build issues or questions about FlyDive Windows, contact the DXT development team.