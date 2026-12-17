param([string]$Python = "python", [string]$RuntimePath)

$ErrorActionPreference = "Stop"
$project = Split-Path -Parent $PSScriptRoot
$runtime = if ($RuntimePath) { $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($RuntimePath) } else { Join-Path $project ".local/mobilerun" }
$venv = Join-Path $runtime "venv"
$exe = Join-Path $venv "Scripts/python.exe"
$ready = Join-Path $runtime "ready-0.7.4"
$worker = Join-Path $project "mobile-run-worker/worker.py"

function Invoke-Checked([string]$Program, [string[]]$Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "MobileRun environment preparation failed (exit $LASTEXITCODE)." }
}

New-Item -ItemType Directory -Force -Path $runtime | Out-Null
if (Test-Path -LiteralPath $ready) {
    Invoke-Checked $exe @("-B", $worker, "--check-runtime")
    return
}
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
    Invoke-Checked $Python @("-B", "-m", "venv", $venv)
}
Invoke-Checked $exe @("-B", "-m", "pip", "install", "--disable-pip-version-check", "mobilerun==0.7.4", "mobilerun-core-local[cloud]==0.6.3")
Invoke-Checked $exe @("-B", "-m", "pip", "check")
Invoke-Checked $exe @("-B", $worker, "--check-runtime")
Set-Content -LiteralPath $ready -Value "0.7.4" -Encoding Ascii
