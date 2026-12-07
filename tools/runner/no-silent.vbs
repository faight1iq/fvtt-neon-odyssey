' Starts no-runner.ps1 with no visible window (window style 0).
' Task Scheduler runs this file through wscript.exe so no console flashes on screen.
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File """ & dir & "\no-runner.ps1"""
CreateObject("WScript.Shell").Run cmd, 0, False
