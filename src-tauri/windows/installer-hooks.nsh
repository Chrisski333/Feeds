; Installer hooks for the Windows setup program (NSIS), included by Tauri's
; installer template right after its own defines and before any page.
;
; 1. Language selection as the very first step. The template shows NSIS'
;    language dialog only on the first installation (it remembers the choice);
;    this version shows it on every interactive run, preselecting the
;    remembered language, else the system language, else English (the first
;    language in tauri.conf.json). Updates (passive/silent) and the elevated
;    restart below keep the language without asking.
;
; 2. "Install for all users" for people who started the setup without
;    administrator rights. The template's own choice (MultiUser.nsh) is only
;    shown when the setup already runs elevated and is silently skipped
;    otherwise, which then always installs for the current user only. Here the
;    choice is offered to everybody; choosing "all users" restarts the setup
;    with administrator rights (Windows asks for confirmation or an
;    administrator password).
;
; Keep this file ASCII: makensis reads includes without a byte order mark in
; the system code page. Texts come from NSIS' own translations.

; ---------------------------------------------------------------------------
; 1. Language selection
; ---------------------------------------------------------------------------

!macroundef MUI_LANGDLL_DISPLAY
!macro MUI_LANGDLL_DISPLAY
  !insertmacro MUI_LANGDLL_VARIABLES
  ReadRegStr $mui.LangDLL.RegistryLanguage "${MUI_LANGDLL_REGISTRY_ROOT}" "${MUI_LANGDLL_REGISTRY_KEY}" "${MUI_LANGDLL_REGISTRY_VALUENAME}"
  ${If} $mui.LangDLL.RegistryLanguage != ""
    StrCpy $LANGUAGE $mui.LangDLL.RegistryLanguage
  ${EndIf}
  ; Language passed on by the elevated restart
  ClearErrors
  ${GetOptions} $CMDLINE "/AMFLANG=" $R9
  ${IfNot} ${Errors}
  ${AndIf} $R9 != ""
    StrCpy $LANGUAGE $R9
  ${ElseIfNot} ${Silent}
  ${AndIf} $PassiveMode != 1
    LangDLL::LangDialog "Installer Language" "Please select a language." A ${MUI_LANGDLL_LANGUAGES} ""
    Pop $LANGUAGE
    ${If} $LANGUAGE == "cancel"
      Abort
    ${EndIf}
  ${EndIf}
!macroend

; ---------------------------------------------------------------------------
; 2. Install mode for setups started without administrator rights
; ---------------------------------------------------------------------------

; Shown before the welcome page; the functions are defined further down (in
; NSIS_HOOK_PREFINISHPAGE) because they use variables of MultiUser.nsh, which
; the template includes after this file.
Page custom AmfInstallModeShow AmfInstallModeLeave

!macro NSIS_HOOK_PREFINISHPAGE
  !insertmacro AMF_INSTALL_MODE_FUNCTIONS
!macroend

!macro AMF_INSTALL_MODE_FUNCTIONS
Var AmfModePage
Var AmfModeAllUsers

Function AmfInstallModeShow
  ; Elevated setups get the template's own page; updates and unattended
  ; installations keep the existing mode.
  ${If} $MultiUser.Privileges == "Admin"
  ${OrIf} $MultiUser.Privileges == "Power"
  ${OrIf} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
  ${OrIf} ${Silent}
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "$(MULTIUSER_TEXT_INSTALLMODE_TITLE)" "$(MULTIUSER_TEXT_INSTALLMODE_SUBTITLE)"
  nsDialogs::Create 1018
  Pop $AmfModePage
  ${NSD_CreateLabel} 0 2u 100% 42u "$(MULTIUSER_INNERTEXT_INSTALLMODE_TOP)"
  Pop $R0
  ${NSD_CreateRadioButton} 15u 50u -15u 10u "$(MULTIUSER_INNERTEXT_INSTALLMODE_ALLUSERS)"
  Pop $AmfModeAllUsers
  ${NSD_CreateRadioButton} 15u 70u -15u 10u "$(MULTIUSER_INNERTEXT_INSTALLMODE_CURRENTUSER)"
  Pop $R0
  ${NSD_Check} $AmfModeAllUsers
  nsDialogs::Show
FunctionEnd

Function AmfInstallModeLeave
  ${NSD_GetState} $AmfModeAllUsers $R0
  ${If} $R0 != ${BST_CHECKED}
    Return
  ${EndIf}
  ; Restart elevated; this instance ends once Windows has started the new one.
  ${GetParameters} $R1
  ClearErrors
  ExecShell "runas" "$EXEPATH" "$R1 /AllUsers /AMFLANG=$LANGUAGE"
  ${If} ${Errors}
    ; Cancelled at the Windows prompt: stay on this page.
    Abort
  ${EndIf}
  Quit
FunctionEnd
!macroend

; ---------------------------------------------------------------------------
; After installing
; ---------------------------------------------------------------------------

!macro NSIS_HOOK_POSTINSTALL
  ; Marker of the taskbar option of version 3.0.0, no longer used.
  Delete "$INSTDIR\pin-to-taskbar.flag"
  ; Moving from "only for me" to "all users": remove the user's own copy so
  ; the program is not installed twice (settings and accounts are kept; they
  ; live in the user's profile, not in the program folder).
  ${If} $MultiUser.InstallMode == "AllUsers"
    ReadRegStr $R0 HKCU "${UNINSTKEY}" "UninstallString"
    ${If} $R0 != ""
      StrCpy $R0 $R0 -1 1
      ${GetParent} $R0 $R1
      ${If} $R1 != $INSTDIR
      ${AndIf} ${FileExists} "$R0"
        DetailPrint "Removing the previous installation in $R1"
        ExecWait '"$R0" /S _?=$R1'
        Delete "$R0"
        RMDir "$R1"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  Delete "$INSTDIR\pin-to-taskbar.flag"
!macroend
