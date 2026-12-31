# DXT Releases

Public release repository for DXT projects. This repository contains publicly downloadable binaries and builds for DXT products.

## Available Releases

### dxtcli
Command-line interface for DXT AI services.

- `dxt-windows-x64.exe` - Windows 64-bit executable (162 MB)
- `dxt-darwin-x64.exe` - macOS 64-bit executable (113 MB)
- `yt-dlp.exe` - YouTube download dependency (23 MB)

**Download:** [Releases](https://github.com/asifinet/dxt-releases/releases)

### dxt3-vscode
Visual Studio Code extension for DXT AI integration.

- `extension.js` - VS Code extension bundle (5 MB)

**Install:** Via VS Code Extension Marketplace or manual installation

### dxt-android
Android application for DXT AI services.

*Build pending - APK will be available in future releases*

### flydive
FlyDive application build.

*Build pending - APK will be available in future releases*

### dxtai-webapp
Web application build and VS Code extension.

- `dxt-ai-chat-2.1.1.vsix` - VS Code extension package

**Download:** [Releases](https://github.com/asifinet/dxt-releases/releases)

## CI/CD Pipeline

This repository uses GitHub Actions for automated releases. The pipeline is triggered on:

- Push to `main` or `master` branch
- Manual workflow dispatch

### Workflow Steps

1. **Checkout** - Clone the repository
2. **Validate** - Check file integrity and structure
3. **Release** - Create or update GitHub releases with assets

## Manual Release Process

To manually create a release:

1. Go to the [Releases](https://github.com/asifinet/dxt-releases/releases) page
2. Click "Draft a new release"
3. Choose a tag version (e.g., `v1.0.0`)
4. Upload the binary files from the respective folders
5. Publish the release

## Automated Release

The CI/CD pipeline automatically:

- Validates file structure
- Checks for required binaries
- Creates releases with proper tagging
- Uploads assets to GitHub Releases

## Structure

```
dxt-releases/
├── dxtcli/           # CLI binaries
├── dxt3-vscode/      # VS Code extension
├── dxt-android/      # Android APK
├── flydive/          # FlyDive app
├── dxtai-webapp/     # Web app builds
└── .github/
    └── workflows/
        └── release.yml
```

## Support

For issues or questions, please contact the DXT team.

## License

Proprietary - DXT AI Services