Set objShell = CreateObject("WScript.Shell")
strDir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
strRepo = CreateObject("Scripting.FileSystemObject").GetParentFolderName(strDir)
strCmd = "cmd.exe /c cd /d """ & strRepo & """ && node analytics_worker.js >> analytics_worker.log 2>&1"
objShell.Run strCmd, 0, False
