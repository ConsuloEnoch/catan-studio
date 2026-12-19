$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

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

Write-Host "Building frontend and starting Catan Studio at http://127.0.0.1:5001 ..." -ForegroundColor Yellow
python -m uv run --no-sync catan-coach play
