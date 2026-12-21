; Installer hooks for the Windows setup program (NSIS), included by Tauri's
; installer template right after its own defines.
;
; Adds a third check box to the finish page: "Programm an die Taskleiste
; anheften". Windows does not let installers pin programs themselves; the only
; supported way is the TaskbarManager API, called by the running app while it
; is in the foreground, and Windows then asks the user to confirm. So the
; installer only leaves a marker file next to the program. On its next start
; the app finds the marker and asks Windows to pin it (once per Windows user,
; see src-tauri/src/taskbar.rs).
;
; Keep this file ASCII: makensis reads includes without a byte order mark in
; the system code page.

!define AMF_PIN_MARKER "pin-to-taskbar.flag"

; Inserted right before the finish page, so the Modern UI defines (colours)
; already exist when the functions below are compiled.
!macro NSIS_HOOK_PREFINISHPAGE
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW AmfFinishPageShow
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE AmfFinishPageLeave
  !insertmacro AMF_FINISH_PAGE_FUNCTIONS
!macroend

!macro AMF_FINISH_PAGE_FUNCTIONS
Var AmfPinCheckbox
Var AmfPinChecked

Function AmfFinishPageShow
  ; The finish page is an nsDialogs page, so further controls can be added
  ; while it is being shown. Tauri's page already has two check boxes (start
  ; the program, desktop shortcut) at 90u and 110u; this one goes below them.
  ${NSD_CreateCheckbox} 120u 130u 195u 10u "Programm an die Taskleiste anheften"
  Pop $AmfPinCheckbox
  SetCtlColors $AmfPinCheckbox "${MUI_TEXTCOLOR}" "${MUI_BGCOLOR}"
  ${NSD_Check} $AmfPinCheckbox
FunctionEnd

Function AmfFinishPageLeave
  ; Runs before the finish page starts the program, so a program started from
  ; here already sees the marker.
  ${NSD_GetState} $AmfPinCheckbox $AmfPinChecked
  ${If} $AmfPinChecked == ${BST_CHECKED}
    FileOpen $0 "$INSTDIR\${AMF_PIN_MARKER}" w
    FileWrite $0 "1"
    FileClose $0
  ${Else}
    Delete "$INSTDIR\${AMF_PIN_MARKER}"
  ${EndIf}
FunctionEnd
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  Delete "$INSTDIR\${AMF_PIN_MARKER}"
!macroend
