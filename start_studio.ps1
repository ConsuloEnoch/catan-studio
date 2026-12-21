param(
    [string]$Policy,
    [switch]$Lan,
    [switch]$QuickTunnel,
    [string]$PublicUrl,
    [ValidateRange(1, 65535)][int]$Port = 5001,
    [switch]$NoBrowser
)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

# Fix editable .pth UTF-8 issue on Windows GBK if needed
$PthFile = Join-Path $Root ".venv\Lib\site-packages\_editable_impl_catan_coach.pth"
if (Test-Path $PthFile) {
    $Content = [System.IO.File]::ReadAllText($PthFile, [System.Text.Encoding]::UTF8)
    if ($Content -match "[^\x00-\x7F]") {
        [System.IO.File]::WriteAllText(
            $PthFile,
            "import os, sys; p = os.path.join(os.path.dirname(sys.prefix), 'src'); p in sys.path or sys.path.insert(0, p)`n",
            [System.Text.Encoding]::ASCII
        )
    }
}

if (($QuickTunnel -and $PublicUrl) -or ($Lan -and ($QuickTunnel -or $PublicUrl))) {
    throw "Choose only one of -Lan, -QuickTunnel or -PublicUrl"
}
if (($QuickTunnel -or $PublicUrl) -and -not $PSBoundParameters.ContainsKey("Port")) { $Port = 5003 }
$playArgs = @("play", "--port", $Port)
if ($QuickTunnel) { $playArgs += "--quick-tunnel" }
if ($PublicUrl) { $playArgs += @("--public-url", $PublicUrl) }
if ($Lan) {
    $playArgs += @("--host", "0.0.0.0")
    Write-Host "LAN multiplayer enabled. Use only on a trusted network." -ForegroundColor Yellow
}
if ($NoBrowser) { $playArgs += "--no-browser" }
Write-Host "Building frontend and starting Catan Studio at http://127.0.0.1:$Port ..." -ForegroundColor Yellow
$settings = @{ 'CATAN_STUDIO_POLICY' = $null; 'OPENBLAS_NUM_THREADS' = '1'; 'OMP_NUM_THREADS' = '1'; 'PYTHONUTF8' = '1' }
$previewPolicy = Join-Path $Root "data\v2\previews\interim01\gnn-s.npz"
if ($Policy) {
    $settings.CATAN_STUDIO_POLICY = (Resolve-Path -LiteralPath $Policy -ErrorAction Stop).Path
} elseif (($Lan -or $QuickTunnel -or $PublicUrl) -and
          -not (Test-Path -LiteralPath (Join-Path $Root "policy.npz")) -and
          (Test-Path -LiteralPath $previewPolicy -PathType Leaf)) {
    # Preview is opt-in per Grandmaster. Unchecked seats keep the stable strategy.
    $settings.CATAN_STUDIO_POLICY = $previewPolicy
    Write-Host "GNN-S interim preview is available as an optional seat setting."
}
$previous = @{}
Push-Location -LiteralPath $Root
try {
    foreach ($key in $settings.Keys) {
        $previous[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
        [Environment]::SetEnvironmentVariable($key, $settings[$key], 'Process')
    }
    & .\.venv\Scripts\python.exe -B -m catan_coach @playArgs
    if ($LASTEXITCODE -ne 0) { throw "Catan Studio exited with code $LASTEXITCODE" }
} finally {
    foreach ($key in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($key, $previous[$key], 'Process')
    }
    Pop-Location
}
