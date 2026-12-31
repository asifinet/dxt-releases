# DXT Releases Upload Script
# This script uploads large binaries to GitHub Releases
# Run this after pushing the repo structure to GitHub

param(
    [string]$Token = $env:GITHUB_TOKEN,
    [string]$Repo = "asifinet/dxt-releases",
    [string]$Tag = "v1.0.0"
)

if (-not $Token) {
    Write-Host "Error: GITHUB_TOKEN environment variable not set" -ForegroundColor Red
    Write-Host "Usage: `$env:GITHUB_TOKEN='your_token'; .\upload-releases.ps1" -ForegroundColor Yellow
    exit 1
}

$headers = @{
    Authorization = "token $Token"
    Accept = "application/vnd.github.v3+json"
}

# Create release if it doesn't exist
Write-Host "Creating release $Tag..." -ForegroundColor Cyan
$releaseBody = @{
    tag_name = $Tag
    name = "Release $Tag"
    body = "DXT Releases - Automated upload"
    draft = $false
    prerelease = $false
} | ConvertTo-Json

try {
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases" -Method Post -Headers $headers -Body $releaseBody -ContentType "application/json"
    Write-Host "Release created: $($release.html_url)" -ForegroundColor Green
} catch {
    Write-Host "Release may already exist, checking..." -ForegroundColor Yellow
    $releases = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases" -Headers $headers
    $release = $releases | Where-Object { $_.tag_name -eq $Tag }
    if (-not $release) {
        Write-Host "Error: Could not create or find release" -ForegroundColor Red
        exit 1
    }
}

$uploadUrl = $release.upload_url -replace '\{/\?name,label\}', ''

# Upload files
$filesToUpload = @(
    @{ Path = "dxtcli\dxt-windows-x64.exe"; Name = "dxt-windows-x64.exe"; Type = "application/octet-stream" },
    @{ Path = "dxtcli\dxt-darwin-x64.exe"; Name = "dxt-darwin-x64.exe"; Type = "application/octet-stream" },
    @{ Path = "dxtcli\yt-dlp.exe"; Name = "yt-dlp.exe"; Type = "application/octet-stream" },
    @{ Path = "dxt3-vscode\extension.js"; Name = "dxt3-vscode-extension.js"; Type = "application/javascript" },
    @{ Path = "dxtai-webapp\dxt-ai-chat-2.1.1.vsix"; Name = "dxt-ai-chat-2.1.1.vsix"; Type = "application/octet-stream" }
)

foreach ($file in $filesToUpload) {
    $fullPath = Join-Path $PSScriptRoot $file.Path
    if (-not (Test-Path $fullPath)) {
        Write-Host "Skipping $($file.Name) - file not found" -ForegroundColor Yellow
        continue
    }
    
    Write-Host "Uploading $($file.Name)..." -ForegroundColor Cyan
    $fileBytes = [System.IO.File]::ReadAllBytes($fullPath)
    
    try {
        $result = Invoke-RestMethod -Uri "$upload`?name=$($file.Name)" -Method Post -Headers $headers -Body $fileBytes -ContentType $file.Type
        Write-Host "✓ Uploaded $($file.Name) ($([math]::Round($result.size/1MB, 2)) MB)" -ForegroundColor Green
    } catch {
        Write-Host "✗ Failed to upload $($file.Name): $_" -ForegroundColor Red
    }
}

Write-Host "`nRelease URL: $($release.html_url)" -ForegroundColor Green
Write-Host "Done!" -ForegroundColor Green