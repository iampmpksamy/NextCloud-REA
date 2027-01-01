; The installer for Windows, for one person and without the rights of an administrator.
; Made by scripts/make-windows-installer.mjs, which gives FILES (a folder), OUT, VERSION and NUMBERS.
; Ends with 0, 3 (something still runs), 4 (not this Windows) or 5 (could not be written).
; Quietly: 6dainas-cloud_…_setup.exe /S      Remove quietly: uninstall.exe /S
Unicode true
!include MUI2.nsh
!include x64.nsh
!include WinVer.nsh
!include LogicLib.nsh

!define APP "6DAiNAS Cloud"
!define ID "com.sixdainas.cloud"
!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\${ID}"
!define RUN "Software\Microsoft\Windows\CurrentVersion\Run"
!define APPROVED "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
!define WEBVIEW "Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

Name "${APP}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\${APP}"
RequestExecutionLevel user
SetCompressor /SOLID zlib
ManifestDPIAware true
ManifestSupportedOS Win10
BrandingText "${APP} ${VERSION}"
VIProductVersion "${NUMBERS}"
VIAddVersionKey ProductName "${APP}"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey FileDescription "Installer of ${APP}"
VIAddVersionKey LegalCopyright "2026 6DAiNAS. AGPL-3.0-only"

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_WELCOMEPAGE_TEXT "Keeps your folders in step with your own server.$\r$\n$\r$\nThis is a test version: keep another copy of your files.$\r$\n$\r$\nIt is installed only for you. No administrator is needed."
!define MUI_FINISHPAGE_RUN "$INSTDIR\6dainas-cloud.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Open ${APP}"
!insertmacro MUI_PAGE_WELCOME
!define MUI_LICENSEPAGE_BUTTON "Next"
!insertmacro MUI_PAGE_LICENSE "${FILES}\LICENSE.txt"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "The program goes. Your synced files, your settings and the access to your server stay. To take back the access as well, sign out in the app first."
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Var again ; 1: the app ran before
Var free

; A program that runs cannot be overwritten
!macro IsFree file
  StrCpy $free 1
  ${If} ${FileExists} "${file}"
    ClearErrors
    FileOpen $1 "${file}" a
    ${If} ${Errors}
      StrCpy $free 0
    ${Else}
      FileClose $1
    ${EndIf}
  ${EndIf}
!macroend

; Up to 15 seconds, and then as long as somebody presses "Retry"
!macro WaitFor file who mark
  StrCpy $2 0
  wait${mark}:
    !insertmacro IsFree "${file}"
    ${If} $free = 0
      IntOp $2 $2 + 1
      ${If} $2 < 60
        Sleep 250
        Goto wait${mark}
      ${EndIf}
      StrCpy $2 0
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${who} Then try again." /SD IDCANCEL IDRETRY wait${mark}
      SetErrorLevel 3
      Goto runs
    ${EndIf}
!macroend

; Asks the running app to end, and waits for it. It is never killed: a file may be on its way
!macro EndRunning un
Function ${un}EndRunning
  StrCpy $again 0
  ; First the one that cannot be asked. Until it has ended, the app goes on
  !insertmacro WaitFor "$INSTDIR\dainas-sync.exe" "dainas-sync is still running. End it." Sync
  !insertmacro IsFree "$INSTDIR\6dainas-cloud.exe"
  ${If} $free = 0
    StrCpy $again 1
    DetailPrint "Asking the running app to end"
    ExecWait '"$INSTDIR\6dainas-cloud.exe" --quit'
  ${EndIf}
  !insertmacro WaitFor "$INSTDIR\6dainas-cloud.exe" "${APP} is still running. Quit it from its icon beside the clock." App
  Return
  runs:
  Call ${un}GoOn
  Abort "Something is still running. Nothing was replaced or removed."
FunctionEnd

; The app ran before, and nobody clicks on a last page that opens it
Function ${un}GoOn
  ${If} $again = 1
    Exec '"$INSTDIR\6dainas-cloud.exe" --background'
  ${EndIf}
FunctionEnd
!macroend
!insertmacro EndRunning ""
!insertmacro EndRunning "un."

Function .onInit
  ; The program is for x64. Windows 11 can run it on ARM as well, Windows 10 cannot
  ${If} ${AtLeastWin10}
    ${If} ${IsNativeAMD64}
      Goto fits
    ${ElseIf} ${IsNativeARM64}
    ${AndIf} ${AtLeastBuild} 22000
      Goto fits
    ${EndIf}
  ${EndIf}
  MessageBox MB_OK|MB_ICONSTOP "${APP} needs Windows 10 or 11 with 64 bits." /SD IDOK
  SetErrorLevel 4
  Quit
  fits:
  SetRegView 64
  ; Always the same place, whatever /D= says: an update has to find what it replaces
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${APP}"
FunctionEnd

Function un.onInit
  SetRegView 64
FunctionEnd

; What was unpacked and is not in its place
Function .onInstFailed
  SetOutPath "$TEMP" ; A folder that is in use cannot go
  RMDir /r "$INSTDIR\new"
FunctionEnd

; Takes one file out of "new". The old one goes only when the new one is there
!macro Place file
  Delete "$INSTDIR\${file}.old"
  ClearErrors
  ${If} ${FileExists} "$INSTDIR\${file}"
    Rename "$INSTDIR\${file}" "$INSTDIR\${file}.old"
  ${EndIf}
  ${IfNot} ${Errors}
    Rename "$INSTDIR\new\${file}" "$INSTDIR\${file}"
    ${If} ${Errors}
      Rename "$INSTDIR\${file}.old" "$INSTDIR\${file}"
      SetErrors
    ${EndIf}
  ${EndIf}
  ${If} ${Errors}
    Goto failed
  ${EndIf}
  Delete "$INSTDIR\${file}.old"
!macroend

Section
  SetShellVarContext current
  ; For everything that ends this section too early, such as a full disk
  SetErrorLevel 5
  ; Unpacked beside the old one, which still runs
  RMDir /r "$INSTDIR\new"
  ClearErrors
  SetOutPath "$INSTDIR\new"
  File "${FILES}\6dainas-cloud.exe"
  File "${FILES}\dainas-sync.exe"
  File "${FILES}\LICENSE.txt"
  WriteUninstaller "$INSTDIR\new\uninstall.exe"
  SetOutPath "$INSTDIR\new\licenses"
  File "${FILES}\licenses\*.*"
  SetOutPath "$INSTDIR"
  ${If} ${Errors}
    Abort "Not everything could be written. Is the disk full? Nothing was replaced."
  ${EndIf}

  Call EndRunning
  SetErrorLevel 5
  !insertmacro Place "dainas-sync.exe"
  !insertmacro Place "LICENSE.txt"
  !insertmacro Place "uninstall.exe"
  ; The texts of an older version may have other names
  Delete "$INSTDIR\licenses\*.txt"
  Delete "$INSTDIR\licenses\*.html"
  CreateDirectory "$INSTDIR\licenses"
  ClearErrors
  CopyFiles /SILENT "$INSTDIR\new\licenses\*.*" "$INSTDIR\licenses"
  ${If} ${Errors}
    Goto failed
  ${EndIf}
  !insertmacro Place "6dainas-cloud.exe"
  RMDir /r "$INSTDIR\new"
  CreateShortcut "$SMPROGRAMS\${APP}.lnk" "$INSTDIR\6dainas-cloud.exe"
  WriteRegStr HKCU "${UNINSTALL}" DisplayName "${APP}"
  WriteRegStr HKCU "${UNINSTALL}" DisplayVersion "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL}" DisplayIcon "$INSTDIR\6dainas-cloud.exe"
  WriteRegStr HKCU "${UNINSTALL}" Publisher "6DAiNAS"
  WriteRegStr HKCU "${UNINSTALL}" URLInfoAbout "https://github.com/iampmpksamy/NextCloud-REA"
  WriteRegStr HKCU "${UNINSTALL}" InstallLocation "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL}" UninstallString '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL}" QuietUninstallString '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL}" EstimatedSize ${SIZE}
  WriteRegDWORD HKCU "${UNINSTALL}" NoModify 1
  WriteRegDWORD HKCU "${UNINSTALL}" NoRepair 1

  ; The window is drawn by a part of Windows, which some computers with Windows 10 do not have yet
  ReadRegStr $0 HKLM "SOFTWARE\WOW6432Node\${WEBVIEW}" "pv"
  ${If} $0 == ""
    ReadRegStr $0 HKCU "Software\${WEBVIEW}" "pv"
  ${EndIf}
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    DetailPrint "WebView2 from Microsoft is missing"
    MessageBox MB_YESNO|MB_ICONINFORMATION "The window needs WebView2 from Microsoft, which this computer does not have yet. Open its download in your browser?" /SD IDNO IDNO without
    ExecShell "open" "https://go.microsoft.com/fwlink/p/?LinkId=2124703"
    without:
  ${EndIf}

  ${If} ${Silent}
    Call GoOn
  ${EndIf}
  SetErrorLevel 0
  Return
  failed:
  Call GoOn
  Abort "Not everything could be replaced. Is the disk full? Try again."
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Call un.EndRunning
  ; Only what was installed, by name: other files in this folder are not ours
  Delete "$INSTDIR\6dainas-cloud.exe"
  Delete "$INSTDIR\dainas-sync.exe"
  Delete "$INSTDIR\LICENSE.txt"
  Delete "$INSTDIR\licenses\*.txt"
  Delete "$INSTDIR\licenses\*.html"
  RMDir "$INSTDIR\licenses"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\${APP}.lnk"
  DeleteRegValue HKCU "${RUN}" "${APP}"
  DeleteRegValue HKCU "${APPROVED}" "${APP}"
  DeleteRegKey HKCU "Software\Classes\AppUserModelId\${ID}"
  DeleteRegKey HKCU "Software\Classes\AllFileSystemObjects\shell\6DAiNASCloud"
  DeleteRegKey HKCU "${UNINSTALL}"
  ; What the window has put aside while drawing. The settings are somewhere else and stay
  RMDir /r "$LOCALAPPDATA\${ID}\EBWebView"
  RMDir "$LOCALAPPDATA\${ID}"
SectionEnd
