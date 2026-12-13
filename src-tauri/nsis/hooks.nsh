; HORMACHUELOS installer polish.
;
; The Tauri bundler includes this file before the installer pages are declared,
; so the !defines below replace the stock MUI2 welcome/finish text.
; Keep it plain ASCII - NSIS reads included files as ANSI here.

BrandingText "HORMACHUELOS"

; The update splash, located now: a macro below expands inside the generated
; installer, where ${__FILEDIR__} would name that folder instead of this one.
!define HM_UPDATE_SPLASH "${__FILEDIR__}\update-splash.bmp"

!define MUI_WELCOMEPAGE_TITLE "Make anything. Just ask."
!define MUI_WELCOMEPAGE_TEXT "This wizard installs HORMACHUELOS on your computer.$\r$\n$\r$\nWebsites, apps and games - built from one chat. AI usage is included."

!define MUI_FINISHPAGE_TITLE "HORMACHUELOS is ready"
!define MUI_FINISHPAGE_TEXT "Your AI studio is installed.$\r$\n$\r$\nClick Finish to start building - or open it later from the Start menu."
!define MUI_FINISHPAGE_RUN_TEXT "Launch HORMACHUELOS"

; Before any file is written: close every running copy of the app, or Windows
; refuses to replace hormachuelos.exe ("Error opening file for writing"). The
; copy that started an update has already exited; this catches the rest - most
; of all the copy Full Control keeps running as administrator, which a normal
; installer is not allowed to close. Only in that case Windows asks once for
; permission (the same yes the person gave when turning Full Control on).
!macro NSIS_HOOK_PREINSTALL
  ; The installer runs as the person, not as administrator (installMode
  ; "currentUser"), so a folder like Program Files - picked on the folder page or
  ; remembered from an old elevated install - refuses every file with the same
  ; "Error opening file for writing". Try one small file first; if it can't be
  ; made, offer the person's own folder (the default) instead.
  ClearErrors
  FileOpen $0 "$INSTDIR\hm-write-test.tmp" w
  ${If} ${Errors}
    ${If} ${Cmd} `MessageBox MB_OKCANCEL|MB_ICONINFORMATION "Windows does not let HORMACHUELOS install into$\r$\n$INSTDIR$\r$\nwithout administrator rights.$\r$\n$\r$\nClick OK to install it in your own folder instead:$\r$\n$LOCALAPPDATA\${PRODUCTNAME}" /SD IDOK IDCANCEL`
      Abort
    ${EndIf}
    StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCTNAME}"
    SetOutPath $INSTDIR
  ${Else}
    FileClose $0
    Delete "$INSTDIR\hm-write-test.tmp"
  ${EndIf}

  nsExec::Exec 'taskkill /F /IM hormachuelos.exe'
  Pop $0
  ; An update runs silently (installMode "quiet"), so nothing would be on
  ; screen between the app closing and reopening: show the app's own splash
  ; for the wait instead - the same pause the old copy needs to let go of its
  ; files. A first install keeps its wizard and the plain wait.
  ${If} $UpdateMode = 1
    InitPluginsDir
    File "/oname=$PLUGINSDIR\hm-update.bmp" "${HM_UPDATE_SPLASH}"
    advsplash::show 2200 250 250 -1 "$PLUGINSDIR\hm-update"
    Pop $0
  ${Else}
    Sleep 1000
  ${EndIf}
  nsExec::Exec 'powershell -NoProfile -NonInteractive -Command "if (Get-Process hormachuelos -ErrorAction SilentlyContinue) { exit 1 } else { exit 0 }"'
  Pop $0
  ${If} $0 == 1
    ExecShellWait "runas" "taskkill.exe" "/F /IM hormachuelos.exe" SW_HIDE
    Sleep 1500
  ${EndIf}
!macroend
