!macro NSIS_HOOK_PREUNINSTALL
  ; Gracefully unmount drives, stop rclone, remove autostart and close running MoeClone
  IfFileExists "$INSTDIR\moeclone.exe" 0 +2
    ExecWait '"$INSTDIR\moeclone.exe" --shutdown-running'
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "MoeClone"
  DeleteRegKey HKCU "Software\Classes\Drive\shell\MoeClone"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\MoeClone"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\MoeClone"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Reclaim managed rclone binaries, VFS disk cache, and WebView2 EBWebView cache automatically
  RMDir /r "$LOCALAPPDATA\MoeClone\bin"
  RMDir /r "$LOCALAPPDATA\MoeClone\cache"
  RMDir /r "$LOCALAPPDATA\com.moebyte.moeclone"

  ; Ask user whether to also remove mount profiles and encrypted cloud credentials
  IfFileExists "$LOCALAPPDATA\MoeClone\config.toml" moeclone_ask_clean 0
  IfFileExists "$LOCALAPPDATA\MoeClone\rclone.conf" moeclone_ask_clean moeclone_done_clean
  moeclone_ask_clean:
    MessageBox MB_YESNO|MB_ICONQUESTION "是否同时删除挂载配置与加密网盘凭据？$\r$\n($LOCALAPPDATA\MoeClone)$\r$\n$\r$\n提示：WinFsp 为系统共享驱动，不会随本软件自动卸载。" IDNO moeclone_done_clean
    RMDir /r "$LOCALAPPDATA\MoeClone"
  moeclone_done_clean:
!macroend