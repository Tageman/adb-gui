param(
    [string]$BuildPython = 'python',
    [string]$Destination = (Join-Path $PSScriptRoot '../src-tauri/resources/phone-agent-runtime')
)
$ErrorActionPreference = 'Stop'
$taskRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$runtimeRoot = [System.IO.Path]::GetFullPath($Destination)
if (-not $runtimeRoot.StartsWith($taskRoot + [System.IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Runtime destination must be inside this checkout.'
}
if (-not [Environment]::Is64BitOperatingSystem) { throw 'Windows x64 is required.' }
if (Test-Path -LiteralPath $runtimeRoot) { throw 'Runtime destination already exists. Choose a new destination or remove the old runtime explicitly.' }
$stagingRoot = $runtimeRoot + '.preparing'
# A failed download/pip install is retried in staging; consumers never see a partial runtime.
New-Item -ItemType Directory -Path $stagingRoot -Force | Out-Null
$archive = Join-Path $stagingRoot 'python-3.12.10-embed-amd64.zip'
# Explicit build-time action only. The application never downloads an interpreter.
Invoke-WebRequest -Uri 'https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip' -OutFile $archive
Expand-Archive -LiteralPath $archive -DestinationPath $stagingRoot -Force
$sitePackages = Join-Path $stagingRoot 'Lib/site-packages'
New-Item -ItemType Directory -Path $sitePackages -Force | Out-Null
& $BuildPython -m pip install --upgrade --disable-pip-version-check --only-binary=:all: --platform win_amd64 --python-version 3.12 --implementation cp --abi cp312 --target $sitePackages -r (Join-Path $taskRoot 'phone-agent-worker/requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'Dependency preparation failed.' }
@('python312.zip', '.', 'Lib/site-packages', 'import site') | Set-Content -LiteralPath (Join-Path $stagingRoot 'python312._pth') -Encoding ascii
& (Join-Path $stagingRoot 'python.exe') -B -c 'import PIL,openai,requests; print("PhoneAgent runtime ready")'
if ($LASTEXITCODE -ne 0) { throw 'Prepared runtime validation failed.' }
'python-3.12.10 / Open-AutoGLM 86f5538' | Set-Content -LiteralPath (Join-Path $stagingRoot '.ready') -Encoding ascii
Remove-Item -LiteralPath $archive
Move-Item -LiteralPath $stagingRoot -Destination $runtimeRoot
