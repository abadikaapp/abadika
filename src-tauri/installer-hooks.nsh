; Abadika installer hooks. Included by the Tauri NSIS template.
; "Start with Windows" is the per-user Run value "Abadika". The template itself
; deletes it on uninstall, but not on an /UPDATE run.
Var AbadikaRunValue

!macro NSIS_HOOK_PREUNINSTALL
  ReadRegStr $AbadikaRunValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    ; "Uninstall before installing" is the installer's default for a newer
    ; version. It runs this uninstaller in place ($EXEDIR is $INSTDIR); an
    ; uninstall from Windows runs a copy in the temp folder. Keep the choice.
    ${If} $EXEDIR == $INSTDIR
    ${AndIf} $AbadikaRunValue != ""
      WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}" "$AbadikaRunValue"
    ${Else}
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${PRODUCTNAME}"
    ${EndIf}
  ${EndIf}
!macroend
