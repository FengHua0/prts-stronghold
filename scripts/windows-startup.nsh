Var prtsSplashProcess
Var prtsSplashUnpacked
Var prtsSplashDone
Var prtsCacheRoot
Var prtsDataRoot
Var prtsPointerIni
Var prtsPickReason
Var prtsStageDir
Var prtsCleanupInstDir
Var prtsSawWindow
Var prtsRetriedSafe
Var prtsLaunchErr
Var prtsLaunchArgs
Var prtsLaunchTry
Var prtsOldRunning
Var prtsOldRunningDir
Var prtsSwitchEvent

!ifndef PRTS_PRODUCT_KEY
  !define PRTS_PRODUCT_KEY "stronghold"
!endif
!ifndef PRTS_PORTABLE_INI_NAME
  !define PRTS_PORTABLE_INI_NAME "prts-portable.ini"
!endif
!ifndef PRTS_POINTER_INI_NAME
  !define PRTS_POINTER_INI_NAME "storage-root.ini"
!endif
!ifndef PRTS_WORKER_FILENAME
  !define PRTS_WORKER_FILENAME ""
!endif

; The portable NSIS stub is 32-bit. $R1 is the quoted command line, $R5 and $R7 are the child handle and PID.
Function PrtsLaunchProcess
  StrCpy $prtsLaunchErr "0"
  System::Call '*(i 68,i 0,i 0,i 0,i 0,i 0,i 0,i 0,i 0,i 0,i 0,i 0,&i2 0,&i2 0,i 0,i 0,i 0,i 0)p.R2'
  System::Call '*(i 0,i 0,i 0,i 0)p.R3'
  System::Call 'kernel32::CreateProcessW(p 0,w R1,p 0,p 0,i 0,i 0,p 0,p 0,p R2,p R3)i.R4 ?e'
  Pop $prtsLaunchErr
  System::Free $R2
  StrCpy $R5 0
  StrCpy $R7 0
  StrCmp $R4 0 prts_created
  StrCpy $prtsLaunchErr "0"
  System::Call '*$R3(p .R5,p .R6,i .R7,i)'
  System::Call 'kernel32::CloseHandle(p R6)'
prts_created:
  System::Free $R3
FunctionEnd

; 32-bit SHELLEXECUTEINFOW (60 bytes, 15 x 4-byte fields): fMask=64 (SEE_MASK_NOCLOSEPROCESS), lpVerb="runas".
Function PrtsShellExecuteElevated
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  StrCpy $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  StrCpy $1 "$prtsLaunchArgs"
  StrCpy $2 "$INSTDIR"
  StrCpy $prtsLaunchErr "0"
  System::Call '*(&w16 "runas")p.r3'
  System::Call '*(&w1024 r0)p.r4'
  System::Call '*(&w1024 r1)p.r5'
  System::Call '*(&w1024 r2)p.r6'
  System::Call '*(i 60,i 64,p 0,p r3,p r4,p r5,p r6,i 1,p 0,p 0,p 0,p 0,i 0,p 0,p 0)p.R2'
  System::Call 'shell32::ShellExecuteExW(p R2)i.R4 ?e'
  Pop $prtsLaunchErr
  StrCpy $R5 0
  StrCpy $R7 0
  ${If} $R4 != 0
    System::Call '*$R2(i,i,p,p,p,p,p,i,p,p,p,p,i,p,p .R5)'
    ${If} $R5 != 0
      System::Call 'kernel32::GetProcessId(p R5)i.R7'
      StrCpy $prtsLaunchErr "0"
    ${EndIf}
  ${EndIf}
  System::Free $R2
  System::Free $3
  System::Free $4
  System::Free $5
  System::Free $6
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

Function PrtsShowSplash
  File /oname=$PLUGINSDIR\prts-splash.exe "prts-splash.exe"
  System::Call 'kernel32::GetCurrentProcessId()i.r0'
  System::Call 'kernel32::CreateEventW(p 0,i 1,i 0,w "Local\PRTS.Stronghold.Splash.$0.Unpacked")p.r1'
  StrCpy $prtsSplashUnpacked $1
  System::Call 'kernel32::CreateEventW(p 0,i 1,i 0,w "Local\PRTS.Stronghold.Splash.$0.Done")p.r1'
  StrCpy $prtsSplashDone $1
  ${If} $prtsSplashUnpacked != 0
  ${AndIf} $prtsSplashDone != 0
    StrCpy $R1 '"$PLUGINSDIR\prts-splash.exe" $0'
    Call PrtsLaunchProcess
    StrCpy $prtsSplashProcess $R5
  ${EndIf}
FunctionEnd

Function PrtsCloseSplash
  ${If} $prtsSplashDone != 0
    System::Call 'kernel32::SetEvent(p $prtsSplashDone)'
    System::Call 'kernel32::CloseHandle(p $prtsSplashDone)'
    StrCpy $prtsSplashDone 0
  ${EndIf}
  ${If} $prtsSplashUnpacked != 0
    System::Call 'kernel32::CloseHandle(p $prtsSplashUnpacked)'
    StrCpy $prtsSplashUnpacked 0
  ${EndIf}
  ${If} $prtsSplashProcess != 0
    Push $0
    System::Call 'kernel32::WaitForSingleObject(p $prtsSplashProcess,i 1000)i.r0'
    ${If} $0 == 258
      ; Release the temporary executable if its splash UI stopped responding.
      System::Call 'kernel32::TerminateProcess(p $prtsSplashProcess,i 1)'
      System::Call 'kernel32::WaitForSingleObject(p $prtsSplashProcess,i 1000)'
    ${EndIf}
    Pop $0
    System::Call 'kernel32::CloseHandle(p $prtsSplashProcess)'
    StrCpy $prtsSplashProcess 0
  ${EndIf}
FunctionEnd

; Input: $0 = directory path, $R8 = PID. Output: $1 = "1" if writable, "0" otherwise.
Function PrtsTestWritableDir
  CreateDirectory "$0"
  ClearErrors
  FileOpen $2 "$0\.probe-$R8" w
  IfErrors prts_dir_unwritable
  FileClose $2
  Delete "$0\.probe-$R8"
  StrCpy $1 "1"
  Return
prts_dir_unwritable:
  StrCpy $1 "0"
FunctionEnd

; Input: $0 = INI path, $1 = data root.
Function PrtsWritePointerIni
  ClearErrors
  FileOpen $2 "$0" w
  IfErrors prts_pointer_done
  FileWriteWord $2 0xFEFF
  FileWriteUTF16LE $2 "[storage]$\r$\ndataRoot=$1$\r$\n"
  FileClose $2
prts_pointer_done:
FunctionEnd

Function PrtsSavePointers
  StrCpy $1 "$prtsDataRoot"
  StrCpy $0 "$EXEDIR\${PRTS_PORTABLE_INI_NAME}"
  Call PrtsWritePointerIni
  ${If} $LOCALAPPDATA != ""
    CreateDirectory "$LOCALAPPDATA\PRTS-Stronghold"
    StrCpy $0 "$prtsPointerIni"
    Call PrtsWritePointerIni
  ${EndIf}
FunctionEnd

; Input: $0 = existing directory path, $2 = required MB. Output: $3 = "1" (ok) / "0" (low), $4 = free MB.
Function PrtsCheckFreeSpaceMb
  StrCpy $3 "1"
  StrCpy $4 "99999"
  System::Call 'kernel32::GetDiskFreeSpaceExW(w r0, *l .r1, p 0, p 0)i.r5'
  ${If} $5 != 0
    System::Int64Op $1 / 1048576
    Pop $4
    ${If} $4 < $2
      StrCpy $3 "0"
    ${EndIf}
  ${EndIf}
FunctionEnd

; Input: $3 = file path. Output: $4 = "1" if file exists and cannot be opened exclusively for write (in use), "0" otherwise.
Function PrtsIsFileLocked
  Push $5
  StrCpy $4 "0"
  IfFileExists "$3" 0 prts_lock_done
  ; GENERIC_WRITE (0x40000000), dwShareMode=0 (exclusive), OPEN_EXISTING (3), FILE_ATTRIBUTE_NORMAL (0x80)
  System::Call 'kernel32::CreateFileW(w r3,i 0x40000000,i 0,p 0,i 3,i 0x80,p 0)i.r5'
  ${If} $5 == -1
    StrCpy $4 "1"
  ${Else}
    System::Call 'kernel32::CloseHandle(p r5)'
  ${EndIf}
prts_lock_done:
  Pop $5
FunctionEnd

; Input: $R1 = command line. Runs hidden (CREATE_NO_WINDOW) and waits up to 2500ms.
Function PrtsRunHiddenWait
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  System::Call '*(i 68,i 0,i 0,i 0,i 0,i 0,i 0,i 0,i 0,i 0,i 0,i 0,&i2 0,&i2 0,i 0,i 0,i 0,i 0)p.R2'
  System::Call '*(i 0,i 0,i 0,i 0)p.R3'
  System::Call 'kernel32::CreateProcessW(p 0,w R1,p 0,p 0,i 0,i 0x08000000,p 0,p 0,p R2,p R3)i.R4'
  System::Free $R2
  ${If} $R4 != 0
    System::Call '*$R3(p .R5,p .R6,i,i)'
    System::Call 'kernel32::CloseHandle(p R6)'
    System::Call 'kernel32::WaitForSingleObject(p R5,i 2500)'
    System::Call 'kernel32::CloseHandle(p R5)'
  ${EndIf}
  System::Free $R3
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
FunctionEnd

; Elevated taskkill fallback when an older sibling build was launched as Administrator.
Function PrtsTaskkillElevated
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $R2
  Push $R4
  Push $R5
  StrCpy $0 "$SYSDIR\taskkill.exe"
  StrCpy $1 '/F /T /IM "${APP_EXECUTABLE_FILENAME}"'
  StrCpy $2 "$SYSDIR"
  System::Call '*(&w16 "runas")p.r3'
  System::Call '*(&w1024 r0)p.r4'
  System::Call '*(&w1024 r1)p.r5'
  System::Call '*(&w1024 r2)p.r6'
  ; fMask = SEE_MASK_NOCLOSEPROCESS (64), nShow = SW_HIDE (0)
  System::Call '*(i 60,i 64,p 0,p r3,p r4,p r5,p r6,i 0,p 0,p 0,p 0,p 0,i 0,p 0,p 0)p.R2'
  System::Call 'shell32::ShellExecuteExW(p R2)i.R4'
  ${If} $R4 != 0
    System::Call '*$R2(i,i,p,p,p,p,p,i,p,p,p,p,i,p,p .R5)'
    ${If} $R5 != 0
      System::Call 'kernel32::WaitForSingleObject(p R5,i 3000)'
      System::Call 'kernel32::CloseHandle(p R5)'
    ${EndIf}
  ${EndIf}
  System::Free $R2
  System::Free $3
  System::Free $4
  System::Free $5
  System::Free $6
  Pop $R5
  Pop $R4
  Pop $R2
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; Input: $3 = executable image filename (e.g. "${APP_EXECUTABLE_FILENAME}").
; Output: $4 = "1" if any running process matches $3 (case-insensitive), "0" otherwise.
Function PrtsIsProcessRunning
  Push $0
  Push $1
  Push $2
  Push $5
  StrCpy $4 "0"
  StrCmp $3 "" prts_proc_done
  ; TH32CS_SNAPPROCESS = 0x00000002
  System::Call 'kernel32::CreateToolhelp32Snapshot(i 2,i 0)i.r0'
  ${If} $0 == -1
  ${OrIf} $0 == 0
    Goto prts_proc_done
  ${EndIf}
  ; 32-bit PROCESSENTRY32W: 9 x 4-byte fields (36 bytes) + WCHAR szExeFile[260] (520 bytes) = 556 bytes
  System::Call '*(i 556,i 0,i 0,p 0,i 0,i 0,i 0,i 0,i 0,&w260 "")p.r1'
  ${If} $1 != 0
    System::Call 'kernel32::Process32FirstW(p r0,p r1)i.r2'
    ${DoWhile} $2 != 0
      System::Call '*$1(i,i,i,p,i,i,i,i,i,&w260 .r5)'
      ${If} $5 == $3
        StrCpy $4 "1"
        ${ExitDo}
      ${EndIf}
      System::Call 'kernel32::Process32NextW(p r0,p r1)i.r2'
    ${Loop}
    System::Free $1
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p r0)'
prts_proc_done:
  Pop $5
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; Input: $3 = executable image filename. Best-effort direct Win32 termination fallback (no external taskkill dependency).
Function PrtsTerminateProcessByName
  Push $0
  Push $1
  Push $2
  Push $5
  Push $6
  Push $7
  Push $8
  StrCmp $3 "" prts_term_done
  System::Call 'kernel32::GetCurrentProcessId()i.r8'
  System::Call 'kernel32::CreateToolhelp32Snapshot(i 2,i 0)i.r0'
  ${If} $0 == -1
  ${OrIf} $0 == 0
    Goto prts_term_done
  ${EndIf}
  System::Call '*(i 556,i 0,i 0,p 0,i 0,i 0,i 0,i 0,i 0,&w260 "")p.r1'
  ${If} $1 != 0
    System::Call 'kernel32::Process32FirstW(p r0,p r1)i.r2'
    ${DoWhile} $2 != 0
      System::Call '*$1(i,i,i .r6,p,i,i,i,i,i,&w260 .r5)'
      ${If} $5 == $3
      ${AndIf} $6 != $8
        ; PROCESS_TERMINATE = 0x0001
        System::Call 'kernel32::OpenProcess(i 1,i 0,i r6)p.r7'
        ${If} $7 != 0
          System::Call 'kernel32::TerminateProcess(p r7,i 1)'
          System::Call 'kernel32::CloseHandle(p r7)'
        ${EndIf}
      ${EndIf}
      System::Call 'kernel32::Process32NextW(p r0,p r1)i.r2'
    ${Loop}
    System::Free $1
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p r0)'
prts_term_done:
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; Input: $3 = executable image filename, $5 = max poll iterations (200ms each). Output: $4 = "0" exited / "1" still running.
Function PrtsWaitProcessExit
  Push $6
  StrCpy $6 "0"
prts_wait_proc_loop:
  Call PrtsIsProcessRunning
  ${If} $4 == "0"
    Goto prts_wait_proc_done
  ${EndIf}
  IntOp $6 $6 + 1
  ${If} $6 >= $5
    Goto prts_wait_proc_done
  ${EndIf}
  Sleep 200
  Goto prts_wait_proc_loop
prts_wait_proc_done:
  Pop $6
FunctionEnd

Function PrtsSetSwitchEvent
  Push $0
  ${If} $prtsSwitchEvent == 0
    System::Call 'kernel32::CreateEventW(p 0,i 1,i 1,w "Local\PRTS.${PRTS_PRODUCT_KEY}.Switching")p.r0'
    StrCpy $prtsSwitchEvent $0
  ${EndIf}
  ${If} $prtsSwitchEvent != 0
    System::Call 'kernel32::SetEvent(p $prtsSwitchEvent)'
  ${EndIf}
  Pop $0
FunctionEnd

Function PrtsClearSwitchEvent
  ${If} $prtsSwitchEvent != 0
    System::Call 'kernel32::ResetEvent(p $prtsSwitchEvent)'
    System::Call 'kernel32::CloseHandle(p $prtsSwitchEvent)'
    StrCpy $prtsSwitchEvent 0
  ${EndIf}
FunctionEnd

; Output: $1 = "1" if a newer instance of this product signaled a version switch, "0" otherwise.
Function PrtsIsSwitchingNow
  Push $2
  Push $3
  StrCpy $1 "0"
  ; SYNCHRONIZE = 0x00100000
  System::Call 'kernel32::OpenEventW(i 0x00100000,i 0,w "Local\PRTS.${PRTS_PRODUCT_KEY}.Switching")p.r2'
  ${If} $2 != 0
    System::Call 'kernel32::WaitForSingleObject(p r2,i 0)i.r3'
    System::Call 'kernel32::CloseHandle(p r2)'
    ${If} $3 == 0
      StrCpy $1 "1"
    ${EndIf}
  ${EndIf}
  Pop $3
  Pop $2
FunctionEnd

; Best-effort wait up to 1s for $prtsOldRunningDir's main executable and app.asar locks to clear so stale cache can be pruned.
; Output: $4 = "0" unlocked / "1" still transiently locked (never fatal once process has exited).
Function PrtsWaitSiblingUnlocked
  Push $6
  StrCpy $4 "0"
  StrCmp $prtsOldRunningDir "" prts_wait_unlock_done
  StrCpy $6 "0"
prts_wait_unlock_loop:
  StrCpy $3 "$prtsOldRunningDir\${APP_EXECUTABLE_FILENAME}"
  Call PrtsIsFileLocked
  ${If} $4 == "0"
    StrCpy $3 "$prtsOldRunningDir\resources\app.asar"
    Call PrtsIsFileLocked
  ${EndIf}
  ${If} $4 == "0"
    Goto prts_wait_unlock_done
  ${EndIf}
  IntOp $6 $6 + 1
  ${If} $6 >= 4
    Goto prts_wait_unlock_done
  ${EndIf}
  Sleep 250
  Goto prts_wait_unlock_loop
prts_wait_unlock_done:
  Pop $6
FunctionEnd

; Clean previous cached build directories under $prtsCacheRoot (keeps active $R9, in-flight tmp-* folders, and any running sibling build).
Function PrtsPruneOldCache
  StrCpy $prtsOldRunning "0"
  StrCpy $prtsOldRunningDir ""
  ${If} $prtsCacheRoot == ""
    Return
  ${EndIf}
  FindFirst $0 $1 "$prtsCacheRoot\*"
prts_prune_loop:
  StrCmp $1 "" prts_prune_done
  StrCmp $1 "." prts_prune_next
  StrCmp $1 ".." prts_prune_next
  StrCmp $1 $R9 prts_prune_next
  StrCpy $2 $1 4
  StrCmp $2 "tmp-" prts_prune_next
  StrCpy $3 "$prtsCacheRoot\$1\${APP_EXECUTABLE_FILENAME}"
  Call PrtsIsFileLocked
  ${If} $4 == "1"
    StrCpy $prtsOldRunning "1"
    StrCpy $prtsOldRunningDir "$prtsCacheRoot\$1"
    Goto prts_prune_next
  ${EndIf}
  StrCpy $3 "$prtsCacheRoot\$1\resources\app.asar"
  Call PrtsIsFileLocked
  ${If} $4 == "1"
    StrCpy $prtsOldRunning "1"
    StrCpy $prtsOldRunningDir "$prtsCacheRoot\$1"
    Goto prts_prune_next
  ${EndIf}
  RMDir /r "$prtsCacheRoot\$1"
prts_prune_next:
  FindNext $0 $1
  Goto prts_prune_loop
prts_prune_done:
  FindClose $0
FunctionEnd

; Direct 1-pass unpack into a versioned local cache (zero CopyFiles / SHFileOperation double-copy).
; Subsequent launches reuse the verified cache instantly without re-extracting ~500 MB.
!macro PrtsPrepareApp
  System::Call 'kernel32::GetCurrentProcessId()i.R8'
  !ifdef APP_64_HASH
    StrCpy $R9 "${APP_64_HASH}" 16
  !else
    !ifdef UNPACK_DIR_NAME
      StrCpy $R9 "${UNPACK_DIR_NAME}" 16
    !else
      StrCpy $R9 "default"
    !endif
  !endif

  StrCpy $prtsCacheRoot ""
  StrCpy $prtsDataRoot ""
  StrCpy $prtsPickReason ""
  StrCpy $prtsCleanupInstDir "0"
  StrCpy $prtsPointerIni "$LOCALAPPDATA\PRTS-Stronghold\${PRTS_POINTER_INI_NAME}"

  ReadINIStr $prtsDataRoot "$EXEDIR\${PRTS_PORTABLE_INI_NAME}" "storage" "dataRoot"
  ${If} $prtsDataRoot == ""
  ${AndIf} $LOCALAPPDATA != ""
    ReadINIStr $prtsDataRoot "$prtsPointerIni" "storage" "dataRoot"
  ${EndIf}

  ${If} $prtsDataRoot != ""
    StrCpy $1 "0"
    ${If} ${FileExists} "$prtsDataRoot\*.*"
      StrCpy $0 "$prtsDataRoot"
      Call PrtsTestWritableDir
    ${EndIf}
    ${If} $1 != "1"
      StrCpy $prtsDataRoot ""
      StrCpy $prtsPickReason "missing"
    ${EndIf}
  ${EndIf}

  ; Recover a moved bundle only if the saved location is unavailable.
  ${If} $prtsDataRoot == ""
    IfFileExists "$EXEDIR\PRTS-Data\${PRTS_PRODUCT_KEY}\profile\*.*" 0 prts_check_auto_placement
    StrCpy $0 "$EXEDIR\PRTS-Data"
    Call PrtsTestWritableDir
    ${If} $1 == "1"
      StrCpy $prtsDataRoot "$0"
      StrCpy $prtsPickReason ""
      Call PrtsSavePointers
    ${EndIf}
  ${EndIf}

prts_check_auto_placement:
  ${If} $prtsDataRoot == ""
  ${AndIf} $prtsPickReason == ""
    ReadEnvStr $3 "SystemDrive"
    ${If} $3 == ""
      StrCpy $3 "C:"
    ${EndIf}
    StrCpy $2 "$EXEDIR" 2
    ${If} $2 != $3
      StrCpy $0 "$EXEDIR\PRTS-Data"
      Call PrtsTestWritableDir
      ${If} $1 == "1"
        StrCpy $prtsDataRoot "$0"
        Call PrtsSavePointers
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ${If} $prtsDataRoot == ""
    Call PrtsCloseSplash
    File /oname=$PLUGINSDIR\prts-splash.exe "prts-splash.exe"
    Delete "$PLUGINSDIR\picked-root.txt"
    ExecWait '"$PLUGINSDIR\prts-splash.exe" --pick-storage "$PLUGINSDIR\picked-root.txt" "${PRODUCT_FILENAME}" "$EXEDIR" "$prtsPickReason"' $0
    ${If} $0 == 2
      SetErrorLevel 0
      Quit
    ${EndIf}
    ClearErrors
    FileOpen $2 "$PLUGINSDIR\picked-root.txt" r
    ${IfNot} ${Errors}
      FileReadWord $2 $0
      ${If} $0 <> 0xFEFF
        FileSeek $2 0 SET
      ${EndIf}
      FileReadUTF16LE $2 $prtsDataRoot
      FileClose $2
      ; Strip trailing CR/LF if any
      StrCpy $0 $prtsDataRoot 1 -1
      ${If} $0 == "$\n"
        StrCpy $prtsDataRoot $prtsDataRoot -1
      ${EndIf}
      StrCpy $0 $prtsDataRoot 1 -1
      ${If} $0 == "$\r"
        StrCpy $prtsDataRoot $prtsDataRoot -1
      ${EndIf}
    ${EndIf}
    ${If} $prtsDataRoot != ""
      Call PrtsSavePointers
    ${EndIf}
    IfSilent prts_picker_resumed
      Call PrtsShowSplash
    prts_picker_resumed:
  ${EndIf}

  ; 3. Export PRTS_DATA_ROOT to Electron and unpack runtime cache directly into <DataRoot>\<product>\runtime-cache
  ${If} $prtsDataRoot != ""
    StrCpy $0 "$prtsDataRoot"
    System::Call 'kernel32::SetEnvironmentVariableW(w "PRTS_DATA_ROOT", w r0)'
    CreateDirectory "$prtsDataRoot\${PRTS_PRODUCT_KEY}"
    StrCpy $0 "$prtsDataRoot\${PRTS_PRODUCT_KEY}\runtime-cache"
    Call PrtsTestWritableDir
    ${If} $1 == "1"
      StrCpy $prtsCacheRoot "$0"
    ${EndIf}
  ${EndIf}

  ; Legacy fallback only if DataRoot could not be resolved/written
  ${If} $prtsCacheRoot == ""
  ${AndIf} $LOCALAPPDATA != ""
    CreateDirectory "$LOCALAPPDATA\PRTS-Cache"
    StrCpy $0 "$LOCALAPPDATA\PRTS-Cache\${PRODUCT_FILENAME}"
    Call PrtsTestWritableDir
    ${If} $1 == "1"
      StrCpy $prtsCacheRoot "$0"
    ${EndIf}
  ${EndIf}
  ${If} $prtsCacheRoot == ""
    CreateDirectory "$TEMP\PRTS-Cache"
    StrCpy $0 "$TEMP\PRTS-Cache\${PRODUCT_FILENAME}"
    Call PrtsTestWritableDir
    ${If} $1 == "1"
      StrCpy $prtsCacheRoot "$0"
    ${EndIf}
  ${EndIf}

  ${If} $prtsCacheRoot != ""
    StrCpy $INSTDIR "$prtsCacheRoot\$R9"
    StrCpy $prtsCleanupInstDir "0"
  ${Else}
    StrCpy $INSTDIR "$PLUGINSDIR\app"
    StrCpy $prtsCleanupInstDir "1"
  ${EndIf}

  ; Prune unlocked stale caches and verify via Win32 process snapshot whether a DIFFERENT build is actually running.
  ; Never treat transient AV/kernel image-section file locks on an already-exited cache folder as a running process.
  Call PrtsPruneOldCache
  StrCpy $3 "${APP_EXECUTABLE_FILENAME}"
  Call PrtsIsProcessRunning
  ${If} $4 == "1"
    StrCpy $3 "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    Call PrtsIsFileLocked
    ${If} $4 == "0"
      StrCpy $prtsOldRunning "1"
    ${Else}
      ; Current $INSTDIR binary is already running -> same version; let Electron second-instance focus it.
      StrCpy $prtsOldRunning "0"
    ${EndIf}
  ${Else}
    StrCpy $prtsOldRunning "0"
  ${EndIf}

  ${If} $prtsOldRunning == "1"
    Call PrtsCloseSplash
    SetSilent normal
    MessageBox MB_YESNO|MB_ICONQUESTION "检测到旧版「${PRODUCT_FILENAME}」正在运行。$\r$\n$\r$\n是否立即关闭旧版并启动当前新版本？$\r$\n（选「是」自动切换至新版；选「否」保持旧版正常运行）" IDYES prts_switch_new_ver
    SetErrorLevel 0
    Quit
prts_switch_new_ver:
    Call PrtsSetSwitchEvent
    ; Stage 1: graceful close (succeeds fast when user's closeBehavior is "quit").
    StrCpy $R1 '"$SYSDIR\taskkill.exe" /IM "${APP_EXECUTABLE_FILENAME}"'
    Call PrtsRunHiddenWait
    StrCpy $3 "${APP_EXECUTABLE_FILENAME}"
    StrCpy $5 8
    Call PrtsWaitProcessExit
    ; Stage 2: force-kill process tree (handles closeBehavior "ask"/"minimize", tray-only, or unresponsive windows).
    ${If} $4 == "1"
      StrCpy $R1 '"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXECUTABLE_FILENAME}"'
      Call PrtsRunHiddenWait
      StrCpy $3 "${APP_EXECUTABLE_FILENAME}"
      StrCpy $5 15
      Call PrtsWaitProcessExit
    ${EndIf}
    ; Stage 2b: direct Win32 TerminateProcess fallback in case taskkill.exe is slow/blocked.
    ${If} $4 == "1"
      StrCpy $3 "${APP_EXECUTABLE_FILENAME}"
      Call PrtsTerminateProcessByName
      StrCpy $5 10
      Call PrtsWaitProcessExit
    ${EndIf}
    ; Stage 3: elevated taskkill fallback when an older build was launched with higher privileges.
    ${If} $4 == "1"
      Call PrtsTaskkillElevated
      StrCpy $3 "${APP_EXECUTABLE_FILENAME}"
      StrCpy $5 15
      Call PrtsWaitProcessExit
    ${EndIf}
    ; Only abort if the old app process itself is genuinely still running after all termination attempts.
    ${If} $4 == "1"
      Call PrtsClearSwitchEvent
      MessageBox MB_OK|MB_ICONEXCLAMATION "无法自动关闭正在运行的旧版程序（可能正以管理员权限运行）。$\r$\n$\r$\n请先手动关闭旧版「${PRODUCT_FILENAME}」窗口或托盘图标，再重新双击当前新版本。"
      SetErrorLevel 1
      Quit
    ${EndIf}
    ; Clean up any lingering sidecar worker from the closed old build (best-effort, non-blocking).
    StrCpy $3 "${PRTS_WORKER_FILENAME}"
    ${If} $3 != ""
      StrCpy $5 3
      Call PrtsWaitProcessExit
      ${If} $4 == "1"
        StrCpy $R1 '"$SYSDIR\taskkill.exe" /F /T /IM "${PRTS_WORKER_FILENAME}"'
        Call PrtsRunHiddenWait
        StrCpy $3 "${PRTS_WORKER_FILENAME}"
        Call PrtsTerminateProcessByName
      ${EndIf}
    ${EndIf}
    ; Give kernel/AV a brief window to release the old sibling binary so PrtsPruneOldCache can reclaim disk space now.
    ; Even if a transient read-lock lingers on the old sibling folder, NEVER abort — new version uses its own $INSTDIR.
    Call PrtsWaitSiblingUnlocked
    Call PrtsPruneOldCache
    Call PrtsClearSwitchEvent
    Call PrtsShowSplash
  ${EndIf}

  ; Fast path: reuse verified versioned cache (0 ms unpack, avoids antivirus re-scan & mid-game I/O stalls).
  IfFileExists "$INSTDIR\.prts-ready" 0 prts_need_unpack
  IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 prts_need_unpack
  IfFileExists "$INSTDIR\ffmpeg.dll" 0 prts_need_unpack
  IfFileExists "$INSTDIR\icudtl.dat" 0 prts_need_unpack
  IfFileExists "$INSTDIR\v8_context_snapshot.bin" 0 prts_need_unpack
  IfFileExists "$INSTDIR\resources.pak" 0 prts_need_unpack
  IfFileExists "$INSTDIR\resources\app.asar" prts_app_ready prts_need_unpack

prts_need_unpack:
  Call PrtsPruneOldCache

  ; Check free disk space before writing payload so low-space C: drives show an actionable message instead of stalling.
  !ifdef APP_64_UNPACKED_SIZE
    IntOp $2 ${APP_64_UNPACKED_SIZE} / 1024
    IntOp $2 $2 + 280
  !else
    StrCpy $2 800
  !endif
  ${If} $prtsCacheRoot != ""
    StrCpy $0 "$prtsCacheRoot"
  ${Else}
    StrCpy $0 "$PLUGINSDIR"
  ${EndIf}
  Call PrtsCheckFreeSpaceMb
  ${If} $3 == "0"
    Call PrtsCloseSplash
    SetSilent normal
    MessageBox MB_OK|MB_ICONSTOP "磁盘可用空间不足，无法完成首次解包。$\r$\n$\r$\n目标位置需要约 $2 MB 空间，当前仅剩 $4 MB。请清理 C 盘空间后重试。"
    SetErrorLevel 1
    Quit
  ${EndIf}

  ; Extract embedded 7z directly into a unique per-PID staging dir in 1 pass (no 7z-out + CopyFiles double-copy).
  !ifdef APP_64
    !ifdef COMPRESS
      SetCompress off
    !endif
    ClearErrors
    File /oname=$PLUGINSDIR\app-64.${COMPRESSION_METHOD} "${APP_64}"
    !ifdef COMPRESS
      SetCompress "${COMPRESS}"
    !endif
    IfFileExists "$PLUGINSDIR\app-64.${COMPRESSION_METHOD}" prts_archive_ready
    Call PrtsCloseSplash
    SetSilent normal
    MessageBox MB_OK|MB_ICONSTOP "无法释放应用安装包，可能是临时目录空间不足或被安全软件拦截。$\r$\n$\r$\n请检查 C 盘空间并将本程序加入 Windows Defender / 360 / 火绒信任区后重试。"
    SetErrorLevel 1
    Quit
prts_archive_ready:
    ${If} $prtsCacheRoot != ""
      StrCpy $prtsStageDir "$prtsCacheRoot\tmp-$R8"
    ${Else}
      StrCpy $prtsStageDir "$INSTDIR"
    ${EndIf}
    RMDir /r "$prtsStageDir"
    CreateDirectory "$prtsStageDir"
    SetOutPath "$prtsStageDir"
    ClearErrors
    Nsis7z::Extract "$PLUGINSDIR\app-64.${COMPRESSION_METHOD}"
    Delete "$PLUGINSDIR\app-64.${COMPRESSION_METHOD}"
  !else
    StrCpy $prtsStageDir "$INSTDIR"
    RMDir /r "$prtsStageDir"
    CreateDirectory "$prtsStageDir"
    SetOutPath "$prtsStageDir"
    !insertmacro extractEmbeddedAppPackage
  !endif

  ; Verify extracted main binary and ASAR before switching to launch.
  IfFileExists "$prtsStageDir\${APP_EXECUTABLE_FILENAME}" 0 prts_unpack_failed
  IfFileExists "$prtsStageDir\resources\app.asar" prts_unpack_verified prts_unpack_failed

prts_unpack_failed:
  SetOutPath $EXEDIR
  RMDir /r "$prtsStageDir"
  Call PrtsCloseSplash
  SetSilent normal
  MessageBox MB_OK|MB_ICONSTOP "应用首次解包失败，主程序文件缺失或被拦截。$\r$\n$\r$\n常见原因：$\r$\n1. Windows Defender / 360 / 火绒拦截隔离了主程序（请加入信任区）$\r$\n2. C 盘可用空间不足（首次解包需约 $2 MB）$\r$\n3. 安装包下载不完整，请重新下载后重试。"
  SetErrorLevel 1
  Quit

prts_unpack_verified:
  FileOpen $0 "$prtsStageDir\.prts-ready" w
  FileWrite $0 "ok"
  FileClose $0

  ${If} $prtsStageDir != $INSTDIR
    ; Release CWD handle on staging dir before atomic NTFS directory rename.
    SetOutPath $EXEDIR
    Rename "$prtsStageDir" "$INSTDIR"
    IfFileExists "$INSTDIR\.prts-ready" 0 prts_rename_fallback
    RMDir /r "$prtsStageDir"
    Goto prts_app_ready
prts_rename_fallback:
    ; If another process locked $INSTDIR mid-race, run cleanly from our unique staging folder and remove it on exit.
    StrCpy $INSTDIR "$prtsStageDir"
    StrCpy $prtsCleanupInstDir "1"
  ${EndIf}

prts_app_ready:
  SetOutPath "$INSTDIR"
!macroend

Function PrtsRunApp
  ${If} $prtsSplashUnpacked != 0
    System::Call 'kernel32::SetEvent(p $prtsSplashUnpacked)'
  ${EndIf}
  StrCpy $prtsRetriedSafe "0"
  StrCpy $prtsLaunchArgs "$R0"
  StrCpy $R1 '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" $R0'

prts_launch_attempt:
  StrCpy $prtsSawWindow "0"
  StrCpy $prtsLaunchTry "0"

prts_launch_retry:
  System::Call 'kernel32::GetTickCount()i.r8'
  Call PrtsLaunchProcess
  ${If} $R5 == 0
  ${AndIf} $prtsLaunchTry < 4
    ${If} $prtsLaunchErr == 32
    ${OrIf} $prtsLaunchErr == 33
    ${OrIf} $prtsLaunchErr == 5
      IntOp $prtsLaunchTry $prtsLaunchTry + 1
      Sleep 750
      Goto prts_launch_retry
    ${EndIf}
  ${EndIf}
  ${If} $R5 == 0
  ${AndIf} $prtsLaunchErr == 740
    System::Call 'kernel32::GetTickCount()i.r8'
    Call PrtsShellExecuteElevated
  ${EndIf}
  ${If} $R5 == 0
    ${If} $prtsLaunchErr != 740
    ${AndIf} $prtsLaunchErr != 1223
    ${AndIf} $prtsCacheRoot != ""
      Delete "$INSTDIR\.prts-ready"
    ${EndIf}
    Call PrtsCloseSplash
    SetSilent normal
    ${IfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      MessageBox MB_OK|MB_ICONSTOP "主程序文件在释放后被安全软件移除或隔离（Windows 错误码：$prtsLaunchErr）。$\r$\n$\r$\n程序目录：$INSTDIR$\r$\n$\r$\n请打开 Windows 安全中心 →「保护历史记录」还原被隔离文件，并将整个所在文件夹及数据目录加入排除项后重试。"
    ${ElseIf} $prtsLaunchErr == 4551
      MessageBox MB_OK|MB_ICONSTOP "主程序被 Windows 11「智能应用控制」拦截（Windows 错误码：4551）。$\r$\n$\r$\n请打开 Windows 安全中心 →「应用和浏览器控制」→「智能应用控制设置」核查并放行后重试。"
    ${ElseIf} $prtsLaunchErr == 740
    ${OrIf} $prtsLaunchErr == 1223
      MessageBox MB_OK|MB_ICONSTOP "需要管理员权限才能启动主程序（Windows 错误码：$prtsLaunchErr）。$\r$\n$\r$\n请右键安装包选择「以管理员身份运行」，并在系统 UAC 权限提示中点击「是」后重试。"
    ${ElseIf} $prtsLaunchErr == 225
    ${OrIf} $prtsLaunchErr == 226
      MessageBox MB_OK|MB_ICONSTOP "主程序被安全软件实时防护阻止（Windows 错误码：$prtsLaunchErr）。$\r$\n$\r$\n程序目录：$INSTDIR$\r$\n$\r$\n请前往 Windows 安全中心「保护历史记录」放行，并将所在文件夹及数据目录加入排除项后重试。"
    ${Else}
      MessageBox MB_OK|MB_ICONSTOP "无法启动主程序（Windows 错误码：$prtsLaunchErr）。$\r$\n$\r$\n程序路径：$INSTDIR\${APP_EXECUTABLE_FILENAME}$\r$\n$\r$\n排查建议：$\r$\n1. 将所在文件夹及数据目录加入安全软件（Windows Defender / 360 / 火绒）排除项$\r$\n2. Windows 11 用户请检查「智能应用控制」设置是否拦截$\r$\n3. 尝试右键安装包选择「以管理员身份运行」$\r$\n$\r$\n已自动标记下次启动重新释放缓存，请在排查后重试。"
    ${EndIf}
    SetErrorLevel 1
    Return
  ${EndIf}
  StrCpy $3 0

prts_find_window:
  StrCpy $4 0
prts_next_window:
  System::Call 'user32::FindWindowExW(p 0,p r4,w "Chrome_WidgetWin_1",p 0)p.r4'
  StrCmp $4 0 prts_wait_frame
  System::Call 'user32::GetWindowThreadProcessId(p r4,*i .r5)i'
  StrCmp $5 $R7 0 prts_next_window
  System::Call 'user32::IsWindowVisible(p r4)i.r6'
  StrCmp $6 0 prts_next_window
  StrCpy $prtsSawWindow "1"
  Goto prts_hide_startup

prts_wait_frame:
  System::Call 'kernel32::WaitForSingleObject(p R5,i 50)i.r5'
  StrCmp $5 258 0 prts_process_exited
  IntOp $3 $3 + 1
  ; Bound the wait for visibility even if Electron remains running without its window.
  IntCmp $3 1800 prts_hide_startup prts_find_window prts_hide_startup

prts_hide_startup:
  Call PrtsCloseSplash
  System::Call 'kernel32::WaitForSingleObject(p R5,i -1)i'

prts_process_exited:
  System::Call 'kernel32::GetTickCount()i.r9'
  System::Call 'kernel32::GetExitCodeProcess(p R5,*i .r0)i.r1'
  System::Call 'kernel32::CloseHandle(p R5)'
  StrCmp $1 0 0 +2
    StrCpy $0 1

  ; If a newer version intentionally terminated this build to switch versions, exit cleanly without safe-GPU retry or crash alert.
  ${If} $0 != 0
    Call PrtsIsSwitchingNow
    ${If} $1 == "1"
      Call PrtsCloseSplash
      SetErrorLevel 0
      Return
    ${EndIf}
  ${EndIf}

  ; Auto-retry once in safe GPU/no-sandbox mode if Electron crashed before showing any window.
  ${If} $0 != 0
  ${AndIf} $prtsSawWindow == "0"
  ${AndIf} $prtsRetriedSafe == "0"
    StrCpy $prtsRetriedSafe "1"
    StrCpy $prtsLaunchArgs '--prts-safe-gpu --disable-gpu --disable-gpu-sandbox --no-sandbox $R0'
    StrCpy $R1 '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --prts-safe-gpu --disable-gpu --disable-gpu-sandbox --no-sandbox $R0'
    Goto prts_launch_attempt
  ${EndIf}

  Call PrtsCloseSplash

  ${If} $0 != 0
  ${AndIf} $prtsSawWindow == "0"
    ${If} $prtsCacheRoot != ""
      Delete "$INSTDIR\.prts-ready"
    ${EndIf}
    SetSilent normal
    MessageBox MB_OK|MB_ICONSTOP "应用启动失败，主窗口未能打开（退出码：$0）。$\r$\n$\r$\n常见原因：$\r$\n1. 安全软件拦截主程序$\r$\n2. 远程桌面（如 ToDesk）或显卡驱动钩子与高权限渲染冲突$\r$\n3. 系统 UAC 策略限制$\r$\n$\r$\n已自动尝试兼容渲染模式并重置缓存，请查看 %APPDATA% 下 startup.log 并反馈给开发者。"
  ${ElseIf} $0 != 0
  ${AndIf} $prtsCacheRoot != ""
    ; Self-healing cache guard: if Electron crashed almost immediately (< 3.5s) with non-zero exit code,
    ; invalidate .prts-ready so the next launch automatically performs a clean re-extraction.
    IntOp $9 $9 - $8
    ${If} $9 >= 0
    ${AndIf} $9 < 3500
      Delete "$INSTDIR\.prts-ready"
    ${EndIf}
  ${EndIf}
  SetErrorLevel $0
FunctionEnd

Function .onInstFailed
  Call PrtsClearSwitchEvent
  Call PrtsCloseSplash
FunctionEnd
