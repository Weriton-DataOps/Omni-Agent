param([string]$Saida)
$C = $PSScriptRoot
$Ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$ud = Join-Path $env:TEMP 'omni-c-linguas-ud'
$arq = Join-Path $Saida 'foto-normal.png'
$p = Start-Process -FilePath $Ele -ArgumentList @("`"$C\gravar.js`"", 'foto', "`"$arq`"", 'normal', '2', "--user-data-dir=`"$ud`"") -NoNewWindow -PassThru -Wait -RedirectStandardOutput (Join-Path $Saida 'out.txt') -RedirectStandardError (Join-Path $Saida 'err.txt')
'saida ' + $p.ExitCode
Get-Content (Join-Path $Saida 'out.txt')
Get-Content (Join-Path $Saida 'err.txt') | Select-String -NotMatch 'cache' | Select-Object -First 20
Test-Path $arq
