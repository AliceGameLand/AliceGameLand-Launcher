Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor lzma
!include "FileFunc.nsh"
!include "LogicLib.nsh"
!define PRODUCT "{{product_name}}"
!define APP "AliceGameLand.exe"
!define REMOVE "Uninstall AliceGameLand.exe"
; Keep the registration used by existing installations, including custom paths.
!define ID "69bd89cc-35ff-5408-9b98-972ba4fb446c"
!define LOCATION "Software\${ID}"
!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\${ID}"
!define WEBVIEW "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
Name "${PRODUCT}"
OutFile "{{out_file}}"
Icon "{{installer_icon}}"
UninstallIcon "{{installer_icon}}"
VIProductVersion "{{version_with_build}}"
VIAddVersionKey "ProductName" "${PRODUCT}"
VIAddVersionKey "FileDescription" "${PRODUCT}"
VIAddVersionKey "FileVersion" "{{version}}"
VIAddVersionKey "ProductVersion" "{{version}}"
VIAddVersionKey "LegalCopyright" "AliceGameLand"
AutoCloseWindow true
Var Scope

!macro selectScope
  SetRegView 64
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/allusers" $R1
  ${IfNot} ${Errors}
    StrCpy $Scope "/allusers"
    SetShellVarContext all
  ${Else}
    ClearErrors
    ${GetOptions} $R0 "/currentuser" $R1
    ${If} ${Errors}
      SetErrorLevel 1
      Quit
    ${EndIf}
    StrCpy $Scope "/currentuser"
    SetShellVarContext current
  ${EndIf}
!macroend

Function .onInit
  ; The Tauri wizard elevates only the worker for a machine-wide install.
  ${If} ${Silent}
    !insertmacro selectScope
    ${If} $INSTDIR == ""
      SetErrorLevel 1
      Quit
    ${EndIf}
    Return
  ${EndIf}
  System::Call 'kernel32::CreateMutexW(p 0, i 1, w "${ID}-setup-wizard") p .r0 ?e'
  Pop $1
  ${If} $1 == 183
    Quit
  ${EndIf}
  StrCpy $R6 ""
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--alice-update-currentuser" $R1
  ${IfNot} ${Errors}
    StrCpy $R6 "--alice-update-currentuser"
  ${Else}
    ClearErrors
    ${GetOptions} $R0 "--alice-update-allusers" $R1
    ${IfNot} ${Errors}
      StrCpy $R6 "--alice-update-allusers"
    ${EndIf}
  ${EndIf}
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  SetRegView 32
  ReadRegStr $R2 HKLM "${WEBVIEW}" "pv"
  ${If} $R2 == ""
  ${OrIf} $R2 == "0.0.0.0"
    ReadRegStr $R2 HKCU "${WEBVIEW}" "pv"
  ${EndIf}
  SetRegView 64
  ${If} $R2 == ""
  ${OrIf} $R2 == "0.0.0.0"
    File /oname=WebView2Setup.exe "{{webview2_bootstrapper_path}}"
    ClearErrors
    ExecWait '"$PLUGINSDIR\WebView2Setup.exe" /silent /install' $R2
    ${If} ${Errors}
    ${OrIf} $R2 != 0
      MessageBox MB_OK|MB_ICONSTOP "WebView2를 설치하지 못했어요. 인터넷 연결을 확인해 주세요."
      SetErrorLevel 1
      Quit
    ${EndIf}
  ${EndIf}
  File /oname=AliceGameLand-Wizard.exe "{{main_binary_path}}"
  ClearErrors
  ExecWait '"$PLUGINSDIR\AliceGameLand-Wizard.exe" --alice-setup "$EXEPATH" $R6' $1
  ${If} ${Errors}
  ${OrIf} $1 != 0
    MessageBox MB_OK|MB_ICONSTOP "설치 화면을 열지 못했어요. 설치 위치와 WebView2를 확인해 주세요."
    SetErrorLevel 1
    Quit
  ${EndIf}
  SetOutPath "$TEMP"
  SetErrorLevel 0
  Quit
FunctionEnd

Section
  SetOutPath "$INSTDIR"
  ; Prepare both files before replacing the running version. Keep unrelated files.
  ClearErrors
  File /oname=AliceGameLand.new "{{main_binary_path}}"
  WriteUninstaller "$INSTDIR\Uninstall AliceGameLand.new"
  IfErrors failed
  StrCpy $0 0
  retry:
  ClearErrors
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\AliceGameLand.new", w "$INSTDIR\${APP}", i 1) i.r1'
  ${If} $1 == 0
    IntOp $0 $0 + 1
    ${If} $0 < 25
      Sleep 200
      Goto retry
    ${EndIf}
    Delete "$INSTDIR\AliceGameLand.new"
    Delete "$INSTDIR\Uninstall AliceGameLand.new"
    SetErrorLevel 2
    Quit
  ${EndIf}
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\Uninstall AliceGameLand.new", w "$INSTDIR\${REMOVE}", i 1) i.r1'
  StrCmp $1 0 failed
  Delete "$INSTDIR\AliceGameLand-Tauri.exe"
  ClearErrors
  WriteRegStr SHCTX "${LOCATION}" "InstallLocation" "$INSTDIR"
  WriteRegStr SHCTX "${UNINSTALL}" "DisplayName" "${PRODUCT} {{version}}"
  WriteRegStr SHCTX "${UNINSTALL}" "DisplayVersion" "{{version}}"
  WriteRegStr SHCTX "${UNINSTALL}" "DisplayIcon" "$INSTDIR\${APP},0"
  WriteRegStr SHCTX "${UNINSTALL}" "Publisher" "AliceGameLand"
  WriteRegStr SHCTX "${UNINSTALL}" "InstallLocation" "$INSTDIR"
  WriteRegStr SHCTX "${UNINSTALL}" "UninstallString" '"$INSTDIR\${REMOVE}" $Scope'
  WriteRegStr SHCTX "${UNINSTALL}" "QuietUninstallString" '"$INSTDIR\${REMOVE}" /S $Scope'
  WriteRegDWORD SHCTX "${UNINSTALL}" "NoModify" 1
  WriteRegDWORD SHCTX "${UNINSTALL}" "NoRepair" 1
  IfErrors failed
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--updated" $R1
  ${If} ${Errors}
    CreateShortcut "$DESKTOP\${PRODUCT}.lnk" "$INSTDIR\${APP}"
    CreateShortcut "$SMPROGRAMS\${PRODUCT}.lnk" "$INSTDIR\${APP}"
  ${EndIf}
  SetErrorLevel 0
  Quit
  failed:
  SetErrorLevel 1
  Quit
SectionEnd

Function un.onInit
  !insertmacro selectScope
  ReadRegStr $R2 SHCTX "${LOCATION}" "InstallLocation"
  ${If} $R2 != "$INSTDIR"
  ${OrIf} $R2 == ""
    SetErrorLevel 1
    Quit
  ${EndIf}
  ${If} ${Silent}
    Return
  ${EndIf}
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  ClearErrors
  CopyFiles /SILENT "$INSTDIR\${APP}" "$PLUGINSDIR"
  Rename "$PLUGINSDIR\${APP}" "$PLUGINSDIR\AliceGameLand-Wizard.exe"
  StrCpy $R5 "$INSTDIR\${REMOVE}"
  ${If} $Scope == "/currentuser"
    CopyFiles /SILENT "$R5" "$PLUGINSDIR"
    StrCpy $R5 "$PLUGINSDIR\${REMOVE}"
  ${EndIf}
  IfErrors failed
  ExecWait '"$PLUGINSDIR\AliceGameLand-Wizard.exe" --alice-remove "$R5" "$INSTDIR" $Scope' $1
  IfErrors failed
  SetOutPath "$TEMP"
  SetErrorLevel $1
  Quit
  failed:
  MessageBox MB_YESNO|MB_ICONQUESTION "제거 화면을 열지 못했어요. 런처를 제거할까요?" IDYES native
  Quit
  native:
FunctionEnd

Section "Uninstall"
  SetOutPath "$TEMP"
  Delete "$INSTDIR\${APP}"
  IfFileExists "$INSTDIR\${APP}" busy
  Delete "$INSTDIR\${REMOVE}"
  IfFileExists "$INSTDIR\${REMOVE}" busy
  Delete "$DESKTOP\${PRODUCT}.lnk"
  Delete "$SMPROGRAMS\${PRODUCT}.lnk"
  DeleteRegKey SHCTX "${UNINSTALL}"
  DeleteRegKey SHCTX "${LOCATION}"
  RMDir "$INSTDIR"
  SetErrorLevel 0
  Quit
  busy:
  SetErrorLevel 2
  Quit
SectionEnd
