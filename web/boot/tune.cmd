@echo off
powercfg -h off
powercfg -s 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c
powercfg -x -monitor-timeout-ac 0
powercfg -x -standby-timeout-ac 0
powercfg -x -disk-timeout-ac 0
for %%s in (WSearch SysMain defragsvc wuauserv WinDefend TrkWks DPS WerSvc) do (sc config %%s start= disabled & sc stop %%s)
schtasks /Change /TN "\Microsoft\Windows\Defrag\ScheduledDefrag" /Disable
schtasks /Change /TN "\Microsoft\Windows\Application Experience\ProgramDataUpdater" /Disable
schtasks /Change /TN "\Microsoft\Windows\Application Experience\AitAgent" /Disable
reg add "HKCU\Control Panel\Desktop" /v ScreenSaveActive /t REG_SZ /d 0 /f
reg add "HKCU\Control Panel\Desktop\WindowMetrics" /v MinAnimate /t REG_SZ /d 0 /f
reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\VisualEffects" /v VisualFXSetting /t REG_DWORD /d 2 /f
reg add "HKCU\Software\Microsoft\ServerManager" /v DoNotOpenServerManagerAtLogon /t REG_DWORD /d 1 /f
reg add "HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management\PrefetchParameters" /v EnablePrefetcher /t REG_DWORD /d 0 /f
rem wait until the desktop itself is up, not just the logon
for /l %%i in (1,1,60) do (tasklist /fi "imagename eq explorer.exe" 2>nul | find /i "explorer.exe" >nul && goto shell & ping -n 6 127.0.0.1 >nul)
:shell
ping -n 420 127.0.0.1 >nul
echo READY>\\.\COM1
exit
