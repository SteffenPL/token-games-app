$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
function Test-Node {
    if (!(Get-Command node.exe -ErrorAction SilentlyContinue) -or !(Get-Command npm.cmd -ErrorAction SilentlyContinue)) { return $false }
    return [int]((node.exe -p 'process.versions.node').Split('.')[0]) -ge 22
}
if (!(Test-Node)) {
    if (!(Get-Command winget.exe -ErrorAction SilentlyContinue)) { throw 'Install Microsoft App Installer (WinGet), then run this script again.' }
    winget.exe install --id OpenJS.NodeJS.LTS --exact --accept-package-agreements --accept-source-agreements
    if ($LASTEXITCODE -ne 0) { throw 'Node.js installation failed. Install Node.js 22 or newer with npm, then retry.' }
    $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') + ';' + $env:Path
    if (!(Test-Node)) { throw 'Open a new PowerShell window and run the script again to use the installed Node.js.' }
}
if (!(Get-Command git.exe -ErrorAction SilentlyContinue)) {
    if (Get-Command winget.exe -ErrorAction SilentlyContinue) {
        winget.exe install --id Git.Git --exact --accept-package-agreements --accept-source-agreements
        if ($LASTEXITCODE -ne 0) { Write-Warning 'Continuing without Git. Project exports need Git.' }
    } else { Write-Warning 'Install Git for Windows to enable project exports.' }
    $env:Path += ';' + [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
}
node.exe install-cli.js
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node.exe bootstrap.js
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd run start
exit $LASTEXITCODE
