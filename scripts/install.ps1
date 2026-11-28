# Install EasyDatabase on Windows (x64).
#   irm https://easydatabase.app/install.ps1 | iex
# Set $env:EASYDATABASE_VERSION = "v0.1.0" before running to pin a version.
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Repo = "hieuvu0611/EasyDatabase"
$Version = if ($env:EASYDATABASE_VERSION) { $env:EASYDATABASE_VERSION } else { "latest" }
$DefaultBaseUrl = ""
$BaseUrl = if ($env:EASYDATABASE_DOWNLOADS_BASE_URL) { $env:EASYDATABASE_DOWNLOADS_BASE_URL.TrimEnd("/") } else { $DefaultBaseUrl.TrimEnd("/") }
$Api = if ($Version -eq "latest" -and $BaseUrl) {
    "$BaseUrl/latest.json"
} elseif ($Version -eq "latest") {
    "https://api.github.com/repos/$Repo/releases/latest"
} else {
    "https://api.github.com/repos/$Repo/releases/tags/$Version"
}

$IsAmd64 = ($env:PROCESSOR_ARCHITECTURE -eq "AMD64") -or ($env:PROCESSOR_ARCHITEW6432 -eq "AMD64")
if (-not $IsAmd64) {
    throw "Unsupported architecture: $($env:PROCESSOR_ARCHITECTURE) (only x64 is published)"
}

Write-Host "Looking up release ($Version)..."
try {
    $Release = Invoke-RestMethod -Uri $Api -Headers @{ "User-Agent" = "easydatabase-installer" }
} catch {
    throw "Could not find release '$Version'. Has a release been published yet? $($_.Exception.Message)"
}

$Asset = $Release.assets | Where-Object { $_.name -match "x64.*\.msi$" } | Select-Object -First 1
if (-not $Asset) { throw "No x64 .msi installer found in release '$Version'." }
$AssetName = [IO.Path]::GetFileName($Asset.name)
if ($AssetName -ne $Asset.name) { throw "Release asset has an invalid filename." }

$TempDir = Join-Path ([IO.Path]::GetTempPath()) ("EasyDatabase-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TempDir | Out-Null
$Msi = Join-Path $TempDir $AssetName
$PrevProgressPreference = $ProgressPreference
try {
    Write-Host "Downloading $($Asset.browser_download_url)"
    $ProgressPreference = "SilentlyContinue"
    Invoke-WebRequest -Uri $Asset.browser_download_url -OutFile $Msi
    $ProgressPreference = $PrevProgressPreference
    Write-Host "Installing (Windows may ask for permission)..."
    $Proc = Start-Process msiexec.exe -ArgumentList "/i `"$Msi`" /passive /norestart" -Wait -PassThru
    if ($Proc.ExitCode -ne 0 -and $Proc.ExitCode -ne 3010) {
        throw "Installer exited with code $($Proc.ExitCode)"
    }
    if ($Proc.ExitCode -eq 3010) {
        Write-Host "Installed. Restart Windows to finish setup, then launch EasyDatabase from the Start menu."
    } else {
        Write-Host "Installed. Launch EasyDatabase from the Start menu."
    }
} finally {
    $ProgressPreference = $PrevProgressPreference
    Remove-Item $TempDir -Recurse -Force -ErrorAction SilentlyContinue
}
