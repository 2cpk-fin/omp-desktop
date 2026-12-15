# Installs OMP Desktop on Windows, and omp itself when it is missing.
#   irm https://raw.githubusercontent.com/2cpk-fin/omp-desktop/main/install.ps1 | iex
$ErrorActionPreference = "Stop"

$repo = "2cpk-fin/omp-desktop"
# The omp release this app was tested with. An omp that is already installed is left alone.
$ompVersion = "19.6.1"

if (Get-Command omp -ErrorAction SilentlyContinue) {
    Write-Host "omp is already installed. Leaving it as it is."
} else {
    Write-Host "Installing omp $ompVersion with its official installer..."
    & ([scriptblock]::Create((Invoke-RestMethod https://omp.sh/install.ps1))) -Binary -Ref "v$ompVersion"
}

$release = Invoke-RestMethod "https://api.github.com/repos/$repo/releases/latest"
$asset = $release.assets | Where-Object { $_.name -like "*_x64-setup.exe" } | Select-Object -First 1
if (-not $asset) { throw "The latest release has no Windows installer." }

$file = Join-Path $env:TEMP $asset.name
Write-Host "Downloading $($asset.name)..."
Invoke-WebRequest $asset.browser_download_url -OutFile $file
Write-Host "Installing..."
Start-Process $file -ArgumentList "/S" -Wait
Remove-Item $file

Write-Host "Installed. Start OMP Desktop from the Start menu."
Write-Host "First time with omp? Open Settings, then Accounts, and sign in to a model provider."
