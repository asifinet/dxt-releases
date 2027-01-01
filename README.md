# DXT Releases

Public release repository for DXT projects. This repository contains publicly downloadable binaries and builds for DXT products.

## Available Releases

### dxtcli
Command-line interface for DXT AI services.

| Asset | Platform | Size |
| --- | --- | --- |
| `dxt-windows-x64.exe` | Windows x64 | 162 MB |
| `dxt-darwin-x64.exe` | macOS x64 | 113 MB |
| `dxt-linux-x64` | Linux x64 | 211 MB |
| `yt-dlp.exe` | Windows dependency | 23 MB |

**Download:** [Releases](https://github.com/asifinet/dxt-releases/releases)

### dxt-android
Android application for DXT AI services.

*Build pending - APK will be available in future releases*

### flydive
FlyDive desktop application (Tauri). Built by the `flydive-build.yml` workflow.

| Asset | Platform |
| --- | --- |
| `flydive-windows-flyDive_0.1.1_x64-setup.exe` | Windows installer |
| `flydive-windows-flyDive_0.1.1_x64_en-US.msi` | Windows MSI |
| `flydive-windows-flydive-widget.exe` | Windows widget |
| `flydive-macos-flyDive_0.1.1_aarch64.dmg` | macOS (Apple Silicon) |
| `flydive-macos-flydive-widget` | macOS widget |
| `flydive-linux-flyDive_0.1.1_amd64.AppImage` | Linux AppImage |
| `flydive-linux-flyDive_0.1.1_amd64.deb` | Linux .deb |
| `flydive-linux-flydive-widget` | Linux widget |

### dxtai-webapp
Web application build and VS Code extension.

- `dxt-ai-chat-2.1.1.vsix` - VS Code extension package

**Download:** [Releases](https://github.com/asifinet/dxt-releases/releases)

## Downloading

Every release ships a `checksums.txt` with SHA-256 hashes for all assets.

```bash
# Download an asset
curl -L -O https://github.com/asifinet/dxt-releases/releases/download/v1.0.0/dxt-windows-x64.exe

# Verify it
curl -L -O https://github.com/asifinet/dxt-releases/releases/download/v1.0.0/checksums.txt
sha256sum -c checksums.txt --ignore-missing
```

On Windows PowerShell:

```powershell
Get-FileHash .\dxt-windows-x64.exe -Algorithm SHA256
```

## CI/CD Pipeline

This repository uses GitHub Actions for automated releases.

### Workflows

| Workflow | File | Trigger | Purpose |
| --- | --- | --- | --- |
| Release | `.github/workflows/release.yml` | push to `main`, manual dispatch | Validates binaries, generates checksums, creates/updates the GitHub Release and uploads all assets |
| FlyDive Build | `.github/workflows/flydive-build.yml` | manual dispatch | Builds the FlyDive Tauri app for Windows, macOS and Linux and publishes the artifacts |

### Release workflow steps

1. **Checkout** - clone this repository
2. **Validate** - verify the expected binary layout under `dxtcli/release/platforms/`
3. **Checksums** - generate `checksums.txt` (SHA-256) for every asset
4. **Release** - create or update the release for the tag and upload all assets
5. **Summary** - write a job summary with the release URL and asset list

### Required secrets

| Secret | Used by | Purpose |
| --- | --- | --- |
| `GITHUB_TOKEN` | `release.yml` | Built-in token, used to create releases and upload assets |
| `DXTCLI_PAT` | `flydive-build.yml` | Personal access token with `repo` scope, used to check out the private `dxtcli` source repository |

Add `DXTCLI_PAT` under **Settings -> Secrets and variables -> Actions -> New repository secret**.

### Triggering a release

```bash
# Automatic: push to main
git push origin main

# Manual: from the CLI
gh workflow run release.yml -f tag=v1.0.1
```

### Version resolution

The release tag is resolved in this order:

1. The `tag` input when the workflow is started manually (`workflow_dispatch`)
2. The `VERSION` file at the repository root (e.g. `1.0.0` becomes `v1.0.0`)
3. The most recent git tag reachable from the commit
4. Fallback `v1.0.0`

To cut a new release, bump `VERSION` and push to `main`:

```bash
echo "1.0.1" > VERSION
git add VERSION && git commit -m "release: v1.0.1" && git push origin main
```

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
├── dxtcli/
│   └── release/
│       └── platforms/
│           ├── windows/      # dxt-windows-x64.exe
│           ├── macos/        # dxt-darwin-x64.exe
│           └── linux/        # dxt-linux-x64
├── dxt-android/          # Android APK
├── flydive/
│   └── release/
│       └── platforms/
│           ├── windows/      # FlyDive Windows installers + widget
│           ├── macos/        # FlyDive macOS DMG + widget
│           ├── linux/        # FlyDive AppImage/deb + widget
│           └── android/      # Android notes
├── dxtai-webapp/         # Web app builds and VSIX
├── checksums.txt         # SHA-256 checksums
├── VERSION               # Release version source (e.g. 1.0.0)
├── upload-releases.ps1   # Manual upload helper
└── .github/
    └── workflows/
        ├── release.yml
        └── flydive-build.yml
```

## Support

For issues or questions, please contact the DXT team.

## License

Proprietary - DXT AI Services
