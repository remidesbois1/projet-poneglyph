<#
    Poneglyph Desktop - Build Script
    ================================
    Builds the Windows installer. The app loads https://poneglyph.fr and adds local OCR.
    The version comes from frontend\src-tauri\Cargo.toml, the bundled files from the
    explicit list in frontend\src-tauri\tauri.conf.json.

    Prerequisites: Rust (https://rustup.rs), Node.js 22+.
    -PyInstaller also needs a Python with desktop_backend\requirements.txt installed.

    Usage:
      .\build_desktop.ps1               # Full build
      .\build_desktop.ps1 -SkipFrontend # Keep the installed npm packages
      .\build_desktop.ps1 -PyInstaller  # Embed Python and PyTorch in the installer
#>

param(
    [switch]$SkipFrontend = $false,
    [switch]$PyInstaller = $false
)

$ErrorActionPreference = "Stop"
$PyInstallerVersion = "6.16.0"
$RepoRoot = $PSScriptRoot
$FrontendDir = Join-Path $RepoRoot "frontend"
$TauriDir = Join-Path $FrontendDir "src-tauri"
$BackendDir = Join-Path $RepoRoot "desktop_backend"
$StandaloneDir = Join-Path $TauriDir "target\pyinstaller"
$Version = [regex]::Match((Get-Content -Raw (Join-Path $TauriDir "Cargo.toml")), '(?m)^version = "([^"]+)"').Groups[1].Value
$InstallerPath = Join-Path $TauriDir "target\release\bundle\nsis\Poneglyph_${Version}_x64-setup.exe"
# The installer weighs about 3 MB. Anything larger means that weights or datasets slipped in.
$MaxInstallerMB = if ($PyInstaller) { 1900 } else { 20 }

# Returns only the exit code: the command's own output goes to the console.
function Invoke-NativeAllowFailure {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(ValueFromRemainingArguments = $true)][string[]]$Arguments
    )

    $previousPreference = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    & $FilePath @Arguments | Out-Host
    $exitCode = $LASTEXITCODE
    $ErrorActionPreference = $previousPreference
    return $exitCode
}

function Invoke-Native {
    $exitCode = Invoke-NativeAllowFailure @args
    if ($exitCode -ne 0) {
        throw "Command failed with exit code ${exitCode}: $args"
    }
}

function Remove-Directory {
    param([Parameter(Mandatory = $true)][string]$Path)

    if (Test-Path -LiteralPath $Path) {
        Remove-Item -LiteralPath $Path -Recurse -Force
    }
}

# Starts the standalone server exactly like the app does and waits for its first answer.
function Test-StandaloneBackend {
    param([Parameter(Mandatory = $true)][string]$Executable)

    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $port = $listener.LocalEndpoint.Port
    $listener.Stop()

    $log = Join-Path $StandaloneDir "smoke-test.log"
    # An empty data folder: the test must not touch the models installed on this machine.
    $dataDir = Join-Path $StandaloneDir "smoke-test-data"
    New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
    $previousAppData = $env:APPDATA
    try {
        $env:APPDATA = $dataDir
        $process = Start-Process -FilePath $Executable -ArgumentList @("--port", $port) `
            -WorkingDirectory (Split-Path $Executable) -PassThru -WindowStyle Hidden `
            -RedirectStandardError $log -RedirectStandardOutput "$log.out"
    } finally {
        $env:APPDATA = $previousAppData
    }
    try {
        $deadline = (Get-Date).AddSeconds(120)
        while ((Get-Date) -lt $deadline -and -not $process.HasExited) {
            try {
                Invoke-RestMethod "http://127.0.0.1:$port/ready" -TimeoutSec 2 | Out-Null
                return
            } catch {
                Start-Sleep -Milliseconds 500
            }
        }
        Get-Content -LiteralPath $log -Tail 30 | Out-Host
        throw "The standalone backend never became ready (full log: $log)."
    } finally {
        if (-not $process.HasExited) {
            Stop-Process -Id $process.Id -Force
        }
    }
}

function Build-StandaloneBackend {
    $python = if ($env:PONEGLYPH_PYTHON) { $env:PONEGLYPH_PYTHON } else { "python" }
    Invoke-Native $python -m pip install "pyinstaller==$PyInstallerVersion"

    Remove-Directory $StandaloneDir
    New-Item -ItemType Directory -Force -Path $StandaloneDir | Out-Null

    $pyInstallerArgs = @(
        "--onedir",
        "--clean",
        "--noconfirm",
        "--name", "local_ocr_server",
        "--distpath", (Join-Path $StandaloneDir "dist"),
        "--workpath", (Join-Path $StandaloneDir "build"),
        "--specpath", $StandaloneDir,
        "--hidden-import", "uvicorn.logging",
        "--hidden-import", "uvicorn.loops.auto",
        "--hidden-import", "uvicorn.protocols.http.auto",
        "--hidden-import", "uvicorn.protocols.websockets.auto",
        "--hidden-import", "uvicorn.lifespan.on",
        "--hidden-import", "huggingface_hub",
        "--collect-all", "transformers"
    )
    # Same data files as the Python version of the installer: registry, prompts...
    $config = Get-Content -Raw -Encoding UTF8 (Join-Path $TauriDir "tauri.conf.json") | ConvertFrom-Json
    foreach ($resource in $config.bundle.resources.PSObject.Properties) {
        if ($resource.Value -like "desktop_backend/*" -and $resource.Name -notlike "*.py") {
            $source = (Resolve-Path -LiteralPath (Join-Path $TauriDir $resource.Name)).Path
            $pyInstallerArgs += @("--add-data", "$source;.")
        }
    }
    $pyInstallerArgs += (Join-Path $BackendDir "local_ocr_server.py")
    Invoke-Native $python -m PyInstaller @pyInstallerArgs

    Test-StandaloneBackend (Join-Path $StandaloneDir "dist\local_ocr_server\local_ocr_server.exe")

    $overlay = Join-Path $StandaloneDir "tauri.standalone.json"
    $resources = @{ "target/pyinstaller/dist/local_ocr_server/" = "desktop_backend/local_ocr_server_bundle/" }
    $json = @{ bundle = @{ resources = $resources } } | ConvertTo-Json -Depth 5
    [System.IO.File]::WriteAllText($overlay, $json)
    return $overlay
}

Write-Host "Poneglyph Desktop $Version - Build" -ForegroundColor Cyan

Write-Host "[1/4] Checking prerequisites..." -ForegroundColor Yellow
$cargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
if (-not (Get-Command cargo -ErrorAction SilentlyContinue) -and (Test-Path (Join-Path $cargoBin "cargo.exe"))) {
    $env:PATH = "$cargoBin;$env:PATH"
}
foreach ($tool in @("cargo", "node", "npm")) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "$tool not found. Install Rust (https://rustup.rs) and Node.js 22+."
    }
}

Push-Location $FrontendDir
try {
    if ($SkipFrontend) {
        Write-Host "[2/4] Keeping the installed npm packages." -ForegroundColor Gray
    } else {
        Write-Host "[2/4] Installing npm packages..." -ForegroundColor Yellow
        Invoke-Native npm ci
    }

    $tauriArgs = @("run", "tauri", "build", "--", "--bundles", "nsis")
    if ($PyInstaller) {
        Write-Host "[3/4] Building the standalone Python backend..." -ForegroundColor Yellow
        $tauriArgs += @("--config", (Build-StandaloneBackend))
    } else {
        Write-Host "[3/4] The installer will use the Python of the machine (-PyInstaller embeds one)." -ForegroundColor Gray
    }

    Write-Host "[4/4] Building the installer..." -ForegroundColor Yellow
    # An installer left by an earlier build must not be mistaken for this one.
    if (Test-Path -LiteralPath $InstallerPath) {
        Remove-Item -LiteralPath $InstallerPath -Force
    }
    Invoke-Native npm @tauriArgs
} finally {
    Pop-Location
}

if (-not (Test-Path -LiteralPath $InstallerPath)) {
    throw "The build did not produce $InstallerPath."
}
$sizeMB = [math]::Round((Get-Item -LiteralPath $InstallerPath).Length / 1MB, 1)
if ($sizeMB -gt $MaxInstallerMB) {
    throw "The installer weighs $sizeMB MB (limit: $MaxInstallerMB MB). Check bundle.resources in tauri.conf.json."
}
Write-Host "Installer: $InstallerPath" -ForegroundColor Green
Write-Host "Size: $sizeMB MB" -ForegroundColor Green
