param(
    [Parameter(Mandatory)]
    [string]$Installer,
    [ValidateSet('currentuser', 'allusers')]
    [string[]]$Scope = @('currentuser', 'allusers'),
    [string]$PayloadReceipt
)

$ErrorActionPreference = 'Stop'
$installerPath = (Resolve-Path -LiteralPath $Installer).Path
$uninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\69bd89cc-35ff-5408-9b98-972ba4fb446c'

function Find-Preview([string]$Hive) {
    Get-ItemProperty -LiteralPath ("Registry::{0}\{1}" -f $Hive, $uninstallKey) -ErrorAction SilentlyContinue
}
function Invoke-NsisWorker([string]$Executable, [string]$Arguments, [string]$Directory) {
    $start = [System.Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $Executable
    $start.Arguments = $Arguments
    $start.WorkingDirectory = $Directory
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $process = [System.Diagnostics.Process]::Start($start)
    try {
        if (!$process.WaitForExit(120000)) {
            $process.Kill()
            throw 'NSIS worker timed out'
        }
        if ($process.ExitCode -ne 0) {
            throw "NSIS worker failed with exit code $($process.ExitCode)"
        }
    } finally {
        $process.Dispose()
    }
}

if ((Find-Preview 'HKEY_CURRENT_USER') -or (Find-Preview 'HKEY_LOCAL_MACHINE')) {
    throw 'Run this test on a machine without an existing Tauri preview installation.'
}

$legacyCache = Join-Path $env:LOCALAPPDATA 'alice-gameland-launcher-updater/installer.exe'
$legacyBefore = (Get-FileHash -LiteralPath $legacyCache -ErrorAction SilentlyContinue).Hash

foreach ($mode in $Scope) {
    $hive = if ($mode -eq 'allusers') { 'HKEY_LOCAL_MACHINE' } else { 'HKEY_CURRENT_USER' }
    $fixture = Join-Path ([IO.Path]::GetTempPath()) ('Alice Tauri setup test ' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $fixture | Out-Null
    $root = Join-Path $fixture 'alice-gameland-launcher'
    Invoke-NsisWorker $installerPath "/S /$mode /D=$root" $fixture

    $files = @(Get-ChildItem -LiteralPath $root -File)
    $uninstaller = @($files | Where-Object Name -like 'Uninstall*.exe')
    if ($files.Count -ne 2 -or $uninstaller.Count -ne 1 -or $files.Name -notcontains 'AliceGameLand.exe') {
        throw "$mode produced unexpected install files"
    }
    $registration = Find-Preview $hive
    if ($registration.UninstallString -ne ('"{0}" /{1}' -f $uninstaller[0].FullName, $mode)) {
        throw "$mode did not register the preview in $hive"
    }
    $userFile = Join-Path $root 'user-settings.txt'
    Set-Content -LiteralPath $userFile -Value 'keep'
    $installedLauncher = Join-Path $root 'AliceGameLand.exe'
    $desktop = if ($mode -eq 'allusers') { [Environment]::GetFolderPath('CommonDesktopDirectory') } else { [Environment]::GetFolderPath('DesktopDirectory') }
    $shortcut = Join-Path $desktop '앨리스의 게임랜드.lnk'
    $originalShortcut = (Get-FileHash -LiteralPath $shortcut).Hash
    $updateKey = (Get-Content -LiteralPath "$PSScriptRoot/../src-tauri/updater.pub" -Raw).Trim()
    $binary = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($installedLauncher))
    if (!$updateKey -or !$binary.Contains($updateKey) -or
        !$binary.Contains('https://github.com/AliceGameLand/AliceGameLand-Launcher/releases/latest/download/tauri-update.json')) {
        throw 'Installed launcher is missing the update key or stable feed'
    }
    $expectedPayload = (Get-FileHash -LiteralPath $installedLauncher).Hash
    # The bundler sets the executable's package type for NSIS during packaging.
    if ($PayloadReceipt) {
        if (Test-Path -LiteralPath $PayloadReceipt) {
            if ((Get-Content -LiteralPath $PayloadReceipt) -ne $expectedPayload) {
                throw 'The two installation scopes contain different launcher binaries'
            }
        } else {
            Set-Content -LiteralPath $PayloadReceipt -Value $expectedPayload
        }
    }
    Set-Content -LiteralPath $installedLauncher -Value 'previous launcher fixture'
    Invoke-NsisWorker $installerPath "/S --updated /$mode /D=$root" $fixture
    $updated = Find-Preview $hive
    if ((Get-FileHash -LiteralPath $installedLauncher).Hash -ne $expectedPayload -or
        (Get-Content -LiteralPath $userFile) -ne 'keep' -or
        $updated.UninstallString -ne $registration.UninstallString -or
        (Get-FileHash -LiteralPath $shortcut).Hash -ne $originalShortcut) {
        throw "$mode update did not replace the launcher and preserve the installation state"
    }
    Write-Output "$mode in-place update passed ($hive)"
    $env:ALICE_TAURI_TEST_PROFILE = $fixture
    $env:ALICE_TAURI_VERIFY_REMOVE_WIZARD = '1'
    try {
        Invoke-NsisWorker $uninstaller[0].FullName "/$mode" $fixture
        $ready = Join-Path $fixture 'remove-wizard-ready'
        $wait = [Diagnostics.Stopwatch]::StartNew()
        while (!(Test-Path -LiteralPath $ready) -or (Get-Process -Name 'AliceGameLand-Wizard' -ErrorAction SilentlyContinue)) {
            if ($wait.Elapsed.TotalSeconds -ge 90) {
                throw "$mode removal timeout. Ready: $(Test-Path -LiteralPath $ready), wizard PID: $((Get-Process -Name AliceGameLand-Wizard -ErrorAction SilentlyContinue).Id)"
            }
            Start-Sleep -Milliseconds 100
        }
        if (!(Find-Preview $hive)) { throw "$mode cancellation removed the installation" }
        Remove-Item -LiteralPath $ready
        Write-Output "$mode Control Panel removal window passed ($hive)"
    } finally {
        Remove-Item Env:ALICE_TAURI_TEST_PROFILE, Env:ALICE_TAURI_VERIFY_REMOVE_WIZARD
    }
    if ($mode -eq 'currentuser') {
        Remove-Item -LiteralPath $userFile
    }

    $env:ALICE_TAURI_TEST_PROFILE = $fixture
    $env:ALICE_TAURI_VERIFY_LOGIN = '1'
    $env:ALICE_TAURI_VERIFY_REMOVE_WIZARD = 'remove'
    $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $fixture 'launcher-webview'
    $launcher = $null
    try {
        $launcher = Start-Process -FilePath $installedLauncher -WorkingDirectory $fixture -WindowStyle Hidden -PassThru
        $wait = [Diagnostics.Stopwatch]::StartNew()
        while (!(Test-Path -LiteralPath (Join-Path $fixture 'login-ready'))) {
            if ($launcher.HasExited -or $wait.Elapsed.TotalSeconds -ge 90) {
                throw "$mode installed launcher did not start"
            }
            Start-Sleep -Milliseconds 100
        }
        if ($launcher.HasExited) { throw "$mode launcher was not running before uninstall" }
        Remove-Item Env:WEBVIEW2_USER_DATA_FOLDER
        Invoke-NsisWorker $uninstaller[0].FullName "/$mode" $fixture
        $wait = [Diagnostics.Stopwatch]::StartNew()
        while (!(Test-Path -LiteralPath $ready) -or (Find-Preview $hive) -or
            (Get-Process -Name 'AliceGameLand-Wizard' -ErrorAction SilentlyContinue)) {
            if ($wait.Elapsed.TotalSeconds -ge 90) {
                throw "$mode uninstall did not reach the completion screen (launcher exited: $($launcher.HasExited))"
            }
            Start-Sleep -Milliseconds 100
        }
        if (!$launcher.HasExited) { throw "$mode uninstall did not stop the launcher" }
    } finally {
        if ($launcher) {
            if (!$launcher.HasExited) { Stop-Process -Id $launcher.Id }
            $launcher.Dispose()
        }
        Remove-Item Env:WEBVIEW2_USER_DATA_FOLDER -ErrorAction SilentlyContinue
        Remove-Item Env:ALICE_TAURI_TEST_PROFILE, Env:ALICE_TAURI_VERIFY_LOGIN, Env:ALICE_TAURI_VERIFY_REMOVE_WIZARD
    }
    if (Find-Preview $hive) {
        throw "$mode left an uninstall registration"
    }
    if ($mode -eq 'allusers') {
        if (@(Get-ChildItem -LiteralPath $root).Name -ne 'user-settings.txt' -or (Get-Content -LiteralPath $userFile) -ne 'keep') {
            throw 'Removal did not preserve the user file'
        }
        Remove-Item -LiteralPath $userFile
        Remove-Item -LiteralPath $root
    } elseif (Test-Path -LiteralPath $root) {
        throw 'Removal left an empty installation folder'
    }
    $resolvedFixture = (Resolve-Path -LiteralPath $fixture).ProviderPath
    $tempRoot = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).ProviderPath.TrimEnd('\')
    if ((Split-Path -Parent $resolvedFixture) -ne $tempRoot -or
        (Split-Path -Leaf $resolvedFixture) -notmatch '^Alice Tauri setup test [0-9a-f]{32}$') {
        throw 'Unexpected test fixture path'
    }
    # WebView2 can briefly retain profile files after the launcher window closes.
    $cleanup = [Diagnostics.Stopwatch]::StartNew()
    while (Test-Path -LiteralPath $resolvedFixture) {
        try {
            Remove-Item -LiteralPath $resolvedFixture -Recurse -Force
        } catch [System.IO.IOException] {
            if ($cleanup.Elapsed.TotalSeconds -ge 30) { throw }
            Start-Sleep -Milliseconds 500
        }
    }
    Write-Output "$mode installation and removal passed ($hive)"
}

if ((Get-FileHash -LiteralPath $legacyCache -ErrorAction SilentlyContinue).Hash -ne $legacyBefore) {
    throw 'The Tauri installer changed the legacy updater cache'
}
