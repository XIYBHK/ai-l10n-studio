; Compile one independent view for both installers. The Tauri template retains
; ownership of extraction, shortcuts, WebView2, registry and uninstall rules.
!tempfile STUDIO_TEMP
!define STUDIO_UI "${STUDIO_TEMP}.exe"
!system 'pwsh.exe -NoProfile -NonInteractive -File "${__FILEDIR__}\..\..\scripts\build-setup.ps1" -OutputFile "${STUDIO_UI}"' = 0

!define MUI_CUSTOMFUNCTION_GUIINIT StudioGui
!define MUI_CUSTOMFUNCTION_UNGUIINIT un.StudioGui
!macro StudioDialog prefix mode
  Function ${prefix}StudioGui
    IfSilent done
    ${GetOptions} $CMDLINE "/P" $0
    IfErrors +2
      Return
    InitPluginsDir
    File "/oname=$PLUGINSDIR\StudioSetup.exe" "${STUDIO_UI}"
    ExecWait '"$PLUGINSDIR\StudioSetup.exe" ${mode} "$EXEPATH" "$INSTDIR"' $0
    IfErrors failed
    SetErrorLevel $0
    Quit
    failed:
      SetErrorLevel 2
      Quit
    done:
  FunctionEnd
!macroend
!insertmacro StudioDialog "" install
!insertmacro StudioDialog "un." uninstall
!delfile "${STUDIO_UI}"
!delfile "${STUDIO_TEMP}"

!macro StudioCheckRunning
  ${GetOptions} $CMDLINE "/STUDIOUI" $0
  ${IfNot} ${Errors}
  ${OrIf} $UpdateMode = 1
    ; Give the updater process time to exit. Never let silent mode kill a
    ; second editor (including portable copies) with work still in progress.
    StrCpy $1 20
    ${Do}
      nsis_tauri_utils::FindProcessCurrentUser "${MAINBINARYNAME}.exe"
      Pop $0
      ${IfThen} $0 != 0 ${|} ${ExitDo} ${|}
      ${IfThen} $UpdateMode != 1 ${|} ${ExitDo} ${|}
      Sleep 100
      IntOp $1 $1 - 1
    ${LoopWhile} $1 > 0
    ${If} $0 = 0
      SetErrorLevel 32
      Abort
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro StudioCheckRunning
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegDWORD SHCTX "${UNINSTKEY}" "StudioMaintenance" 1
  ; MUI_UNGETLANGUAGE otherwise opens its own picker before un.onGUIInit.
  WriteRegStr HKCU "${MANUPRODUCTKEY}" "Installer Language" "$LANGUAGE"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro StudioCheckRunning
  ${GetOptions} $CMDLINE "/STUDIOPURGE" $0
  ${IfNot} ${Errors}
    StrCpy $DeleteAppDataCheckboxState 1
  ${EndIf}
!macroend
