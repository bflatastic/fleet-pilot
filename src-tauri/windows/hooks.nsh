; Fleet Pilot was an Electron app up to 0.9.2, installed for the user by its own installer. That copy
; is closed and removed before this one goes in, so the two never run at once. The data folder is
; part of neither install (see src/main/paths.ts): tasks, sessions, rules and settings carry over.
!define ELECTRON_APP "Software\e2d7d83e-7c10-52a7-be92-16c4f01819db"

!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $R0 HKCU "${ELECTRON_APP}" "InstallLocation"
  StrCmp $R0 "" electron_done
  IfFileExists "$R0\Uninstall Fleet Pilot.exe" 0 electron_done
  DetailPrint "Removing the Electron version of Fleet Pilot from $R0"
  ; Closed as its window's close button would close it, so its engine stops cleanly and running
  ; work resumes in this version. Then up to 15 seconds for it to finish.
  nsExec::Exec 'taskkill /im "Fleet Pilot.exe"'
  Pop $R2
  StrCpy $R1 0
  electron_wait:
    ; find exits with 0 while the process is still listed.
    nsExec::Exec 'cmd /c tasklist /nh /fi "imagename eq Fleet Pilot.exe" | find /i "Fleet Pilot.exe"'
    Pop $R2
    StrCmp $R2 "0" 0 electron_closed
    IntOp $R1 $R1 + 1
    IntCmp $R1 30 electron_closed
    Sleep 500
    Goto electron_wait
  electron_closed:
  ; _?= runs the uninstaller in place and waits for it, so it is left behind for us to delete.
  ExecWait '"$R0\Uninstall Fleet Pilot.exe" /currentuser /S _?=$R0'
  Delete "$R0\Uninstall Fleet Pilot.exe"
  RMDir "$R0"
  electron_done:
!macroend
