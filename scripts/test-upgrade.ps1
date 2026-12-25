param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$PayloadReceipt
)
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
curl.exe --fail --location --retry 3 --output $previous https://github.com/AliceGameLand/AliceGameLand-Launcher/releases/download/v1.0.84/alice-gameland-setup-1.0.84.exe
if ($LASTEXITCODE -or (Get-FileHash $previous).Hash -ne 'C42ADCFB4AF23A98DBFAA24912CB4DD8AB181A1303B6D770523925F2B42AA75C') {
    throw 'The previous installer does not match the released file'
}
$old = Start-Process -FilePath $previous -ArgumentList "/S /currentuser /D=$root" -WindowStyle Hidden -PassThru
if (!$old.WaitForExit(60000) -or $old.ExitCode -ne 0 -or !(Test-Path $installed)) { throw 'Previous setup failed' }
Set-Content -LiteralPath (Join-Path $root 'keep.txt') -Value 'user data'
$env:ALICE_TAURI_TEST_PROFILE = $fixture.FullName
$env:ALICE_TAURI_VERIFY_LOGIN = '1'
# Supply the same NSIS parameters as the installed Tauri updater.
$setup = Start-Process -FilePath $Installer -ArgumentList '/P /UPDATE --alice-update-currentuser' -WindowStyle Hidden -PassThru
if (!$setup.WaitForExit(120000) -or $setup.ExitCode -ne 0) { throw 'Automatic installation did not finish' }
for ($i = 0; $i -lt 180 -and !(Test-Path $receipt); $i++) { Start-Sleep -Milliseconds 500 }
if (!(Test-Path $receipt)) { throw 'The restarted launcher did not show the login screen' }
if ((Get-Content (Join-Path $root 'keep.txt')) -ne 'user data') { throw 'Missing user file' }
$registered = (Get-ItemProperty "HKCU:\$key").InstallLocation
if ($registered -ne $root) { throw "Incorrect registered path $registered, expected $root" }
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$actual = (Get-Item $installed).VersionInfo.ProductVersion
if ($actual -notin @($version, "$version.0")) { throw "Installed $actual, expected $version" }
$expected = (Get-Content -LiteralPath $PayloadReceipt -Raw).Trim()
$payload = (Get-FileHash -LiteralPath $installed).Hash
if ($payload -ne $expected) { throw "Upgraded payload $payload differs from clean installation $expected" }
if (!(Select-String -LiteralPath (Join-Path $fixture.FullName 'logs/launcher.log') -SimpleMatch 'Resumed after automatic update' -Quiet)) {
    throw 'Expected direct restart without setup WebView'
}
Write-Output "Verified installed version $version and payload $payload"
Write-Output '1.0.84 upgrade, data preservation and automatic restart passed'
