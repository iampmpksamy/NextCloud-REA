; The installer for Windows, for one person and without the rights of an administrator.
; Made by scripts/make-windows-installer.mjs, which gives FILES (a folder), OUT, VERSION and NUMBERS.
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
SetCompressor /SOLID lzma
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
!insertmacro MUI_PAGE_LICENSE "${FILES}\LICENSE.txt"
!define MUI_LICENSEPAGE_BUTTON "Next"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "The program goes. Your synced files, your settings and the access to your server stay. To take back the access as well, sign out in the app first."
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Var again

; A program that runs cannot be overwritten. $0: 1 if this one is free
!macro IsFree file
  StrCpy $0 1
  ${If} ${FileExists} "${file}"
    ClearErrors
    FileOpen $1 "${file}" a
    ${If} ${Errors}
      StrCpy $0 0
    ${Else}
      FileClose $1
    ${EndIf}
  ${EndIf}
!macroend

; Asks the running program to end, and waits for it. It is never killed: a file may be on its way
!macro EndRunning un
Function ${un}EndRunning
  StrCpy $again 0
  !insertmacro IsFree "$INSTDIR\6dainas-cloud.exe"
  ${If} $0 = 0
    StrCpy $again 1
    DetailPrint "Asking the running program to end"
    ExecWait '"$INSTDIR\6dainas-cloud.exe" --quit'
  ${EndIf}
  StrCpy $2 0
  wait:
    !insertmacro IsFree "$INSTDIR\6dainas-cloud.exe"
    StrCpy $3 $0
    !insertmacro IsFree "$INSTDIR\dainas-sync.exe"
    ${If} $3 = 1
    ${AndIf} $0 = 1
      Return
    ${EndIf}
    IntOp $2 $2 + 1
    ${If} $2 < 60
      Sleep 250
      Goto wait
    ${EndIf}
    StrCpy $2 0
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${APP} is still running. Quit it from its icon beside the clock, and end dainas-sync if it runs. Then try again." /SD IDCANCEL IDRETRY wait
  SetErrorLevel 3
  Abort "${APP} is still running. Nothing was changed."
FunctionEnd
!macroend
!insertmacro EndRunning ""
!insertmacro EndRunning "un."

Function .onInit
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "${APP} needs Windows 10 or 11 with 64 bits." /SD IDOK
    SetErrorLevel 4
    Abort
  ${EndIf}
  SetRegView 64
FunctionEnd

Function un.onInit
  SetRegView 64
FunctionEnd

Section
  SetShellVarContext current
  Call EndRunning
  SetOutPath "$INSTDIR"
  SetOverwrite on
  ClearErrors
  File "${FILES}\6dainas-cloud.exe"
  File "${FILES}\dainas-sync.exe"
  File "${FILES}\LICENSE.txt"
  SetOutPath "$INSTDIR\licenses"
  File "${FILES}\licenses\*.*"
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateShortcut "$SMPROGRAMS\${APP}.lnk" "$INSTDIR\6dainas-cloud.exe"
  ${If} ${Errors}
    SetErrorLevel 5
    Abort "Not everything could be written. Is the disk full?"
  ${EndIf}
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

  ; It ran before the update, and nobody clicks on the last page: go on
  ${If} $again = 1
  ${AndIf} ${Silent}
    Exec '"$INSTDIR\6dainas-cloud.exe" --background'
  ${EndIf}
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Call un.EndRunning
  ; Only what was installed, by name: other files in this folder are not ours
  Delete "$INSTDIR\6dainas-cloud.exe"
  Delete "$INSTDIR\dainas-sync.exe"
  Delete "$INSTDIR\LICENSE.txt"
  !include "${FILES}\..\remove.nsh"
  RMDir "$INSTDIR\licenses"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\${APP}.lnk"
  DeleteRegValue HKCU "${RUN}" "${APP}"
  DeleteRegValue HKCU "${APPROVED}" "${APP}"
  DeleteRegKey HKCU "Software\Classes\AppUserModelId\${ID}"
  DeleteRegKey HKCU "${UNINSTALL}"
  ; What the window has put aside while drawing. The settings are somewhere else and stay
  RMDir /r "$LOCALAPPDATA\${ID}\EBWebView"
  RMDir "$LOCALAPPDATA\${ID}"
SectionEnd
