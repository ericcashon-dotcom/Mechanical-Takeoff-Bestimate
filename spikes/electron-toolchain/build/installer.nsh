; Extra NSIS steps for the Pipe Takeoff installer (electron-builder "nsis.include").
;
; electron-builder's installer template always keeps a full copy of the installer in
;   %LOCALAPPDATA%\<package name>-updater\installer.exe
; for electron-updater, and its uninstaller never removes it. Pipe Takeoff has no
; auto-update (rule 4: the app never talks to the network), so that copy is ~100 MB of
; dead weight that would also survive an uninstall. Remove it.

!include "FileFunc.nsh"

!macro ptRemoveStoredInstaller
  !ifdef APP_INSTALLER_STORE_FILE
    Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
    ${GetParent} "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}" $R9
    ; RMDir without /r only removes the folder when it is empty.
    RMDir "$R9"
  !endif
!macroend

; Runs at the end of the install section, after the template has stored the copy.
!macro customInstall
  !insertmacro ptRemoveStoredInstaller
!macroend

; Runs at the start of the uninstall section (cleans up after older installers too).
!macro customUnInstall
  !insertmacro ptRemoveStoredInstaller
!macroend
