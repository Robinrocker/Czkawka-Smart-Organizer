# Build a single-file Windows EXE with PyInstaller.
# Usage (PowerShell, from the repository root):
#   python -m venv env
#   .\env\Scripts\python.exe -m pip install -r requirements.txt
#   .\build.ps1                # or: .\build.ps1 -Python "path\to\python.exe"
param(
    [string]$Python = '',
    [string]$Name = 'Czkawka-Smart-Organizer'
)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
if (-not $Python) {
    $venv = Join-Path $root 'env\Scripts\python.exe'
    $Python = if (Test-Path $venv) { $venv } else { 'python' }
}
$src = Join-Path $root 'app.pyw'
$pyiArgs = @('-m', 'PyInstaller', '--noconfirm', '--onefile', '--windowed', '--noupx',
          '--name', $Name,
          '--distpath', (Join-Path $root 'dist'),
          '--workpath', (Join-Path $root 'build'),
          '--specpath', (Join-Path $root 'build'),
          '--paths', $root,
          '--hidden-import', 'smart_intake_engine',
          '--hidden-import', 'win32timezone')
$icon = Join-Path $root 'assets\app_icon.ico'
if (Test-Path $icon) { $pyiArgs += @('--icon', $icon, '--add-data', "$icon;assets") }
& $Python @pyiArgs $src
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host "Done: $(Join-Path $root "dist\$Name.exe")"
Write-Host 'Place config.json (optional) next to the EXE. Verify with: <exe> --check'
exit 0
