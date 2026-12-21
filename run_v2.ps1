[CmdletBinding()]
param(
    [ValidateSet('status','all','smoke','pilot','pilot-train','corpus','train','positions','formal','pause')]
    [string]$Stage = 'status',
    [ValidateRange(1,32)][int]$Workers = 5,
    [ValidateSet('auto','cpu','cuda')][string]$Device = 'cuda',
    [ValidatePattern('^[A-Za-z0-9_-]+$')][string]$Run = 'run01',
    [switch]$Background
)

$ErrorActionPreference = 'Stop'
$python = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python)) { throw 'Create the project virtual environment first.' }
$output = Join-Path $PSScriptRoot "data\v2\$Run"
$arguments = @('-B','-u','-m','catan_coach.v2',$Stage,'--out',"data/v2/$Run",'--workers',"$Workers",'--device',$Device)
$settings = @{'PYTHONHASHSEED'='0';'PYTHONUTF8'='1';'OMP_NUM_THREADS'='1';'OPENBLAS_NUM_THREADS'='1';'MKL_NUM_THREADS'='1'}
$previous = @{}
Push-Location -LiteralPath $PSScriptRoot
try {
    foreach ($key in $settings.Keys) {
        $previous[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
        [Environment]::SetEnvironmentVariable($key, $settings[$key], 'Process')
    }
    if ($Background -and $Stage -notin @('status','pause')) {
        New-Item -ItemType Directory -Path $output -Force | Out-Null
        $log = Join-Path $output ("campaign-" + [DateTime]::Now.ToString('yyyyMMdd-HHmmss-fff'))
        $job = Start-Process -FilePath $python -ArgumentList $arguments -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardOutput "$log.log" -RedirectStandardError "$log.err" -PassThru
        Write-Output "Process $($job.Id) started. Log $log.log"
    } else {
        & $python @arguments
        if ($LASTEXITCODE -ne 0) { throw "V2 command failed with exit code $LASTEXITCODE" }
    }
} finally {
    foreach ($key in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($key, $previous[$key], 'Process')
    }
    Pop-Location
}
