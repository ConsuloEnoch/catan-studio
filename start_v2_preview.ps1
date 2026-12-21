param([switch]$Interim)
$ErrorActionPreference = 'Stop'
if ($Interim) {
    $preview = Join-Path $PSScriptRoot 'data\v2\previews\interim01\gnn-s.npz'
    $label = 'interim (146 training games, 24 development games)'
} else {
    $preview = Join-Path $PSScriptRoot 'data\v2\run01\preview.npz'
    $label = '40 trial games'
}
if (-not (Test-Path -LiteralPath $preview -PathType Leaf)) {
    throw 'The local preview checkpoint is missing. Start stable mode with start_studio.ps1.'
}
Write-Host "GNN-S preview from $label. Formal strength checks are still pending." -ForegroundColor Yellow
& (Join-Path $PSScriptRoot 'start_studio.ps1') -Policy $preview
