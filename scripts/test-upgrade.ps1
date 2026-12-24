param([Parameter(Mandatory)][string]$Installer)
$ErrorActionPreference = 'Stop'
$key = 'Software\69bd89cc-35ff-5408-9b98-972ba4fb446c'
if (!$env:RUNNER_TEMP -or (Test-Path "HKCU:\$key") -or (Test-Path "HKLM:\$key")) {
    throw 'Upgrade verification needs a clean Windows runner'
}

$fixture = New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP "Alice 업데이트 $([guid]::NewGuid())")
$root = Join-Path $fixture.FullName 'alice-gameland-launcher'
$previous = Join-Path $fixture.FullName 'previous.exe'
$installed = Join-Path $root 'AliceGameLand.exe'
$receipt = Join-Path $fixture.FullName 'login-ready'
curl.exe --fail --location --retry 3 --output $previous https://github.com/AliceGameLand/AliceGameLand-Launcher/releases/download/v1.0.78/alice-gameland-setup-1.0.78.exe
if ($LASTEXITCODE -or (Get-FileHash $previous).Hash -ne '72DE84E2E6BCEE4FC1D55C2E0693DCC54780EB9AE6EB44D792E51024DB3BB094') {
    throw 'The previous installer does not match the released file'
}
$old = Start-Process -FilePath $previous -ArgumentList "/S /currentuser /D=$root" -WindowStyle Hidden -PassThru
if (!$old.WaitForExit(60000) -or $old.ExitCode -ne 0 -or !(Test-Path $installed)) { throw 'Previous setup failed' }
Set-Content -LiteralPath (Join-Path $root 'keep.txt') -Value 'user data'
$env:ALICE_TAURI_TEST_PROFILE = $fixture.FullName
$env:ALICE_TAURI_VERIFY_LOGIN = '1'
# Supply the same NSIS parameters as the installed Tauri updater.
$setup = Start-Process -FilePath $Installer -ArgumentList '/P /UPDATE --alice-update-currentuser' -WindowStyle Hidden -PassThru
if (!$setup.WaitForExit(65000) -or $setup.ExitCode -ne 0) { throw 'Automatic installation did not finish' }
for ($i = 0; $i -lt 90 -and !(Test-Path $receipt); $i++) { Start-Sleep -Milliseconds 500 }
if (!(Test-Path $receipt) -or (Get-Content (Join-Path $root 'keep.txt')) -ne 'user data' -or
    (Get-ItemProperty "HKCU:\$key").InstallLocation -ne $root -or
    (Get-FileHash $installed).Hash -ne (Get-FileHash 'src-tauri/target/release/alice-gameland.exe').Hash) {
    throw 'Update did not preserve the installation and restart at login'
}
Write-Output '1.0.78 upgrade, data preservation and automatic restart passed'
