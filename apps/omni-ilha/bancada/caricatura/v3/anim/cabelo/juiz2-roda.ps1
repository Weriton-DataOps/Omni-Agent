# Roda o juiz2-medir.js escondido, sem ELECTRON_RUN_AS_NODE, e espera o PID que ele mesmo abriu.
$ErrorActionPreference = 'Stop'
$A = $PSScriptRoot
$Ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$argsEle = @(('"' + $A + '\juiz2-medir.js"'), ('"' + $A + '\juiz2-custo.json"'), '2', '15', '20')
$p = Start-Process -FilePath $Ele -ArgumentList $argsEle -PassThru -NoNewWindow -RedirectStandardOutput ($A + '\juiz2-log.txt') -RedirectStandardError ($A + '\juiz2-err.txt')
$id = $p.Id
Write-Output ('PID ' + $id)
$p.WaitForExit()
$cod = $p.ExitCode
Write-Output ('saiu ' + $cod)
