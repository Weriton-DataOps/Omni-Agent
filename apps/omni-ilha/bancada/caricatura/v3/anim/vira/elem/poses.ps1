# Fotos de poses fixas pelo elem-gravar.js (Electron com janela escondida, sem ELECTRON_RUN_AS_NODE).
#   poses.ps1 <pasta> <tam> <yaw[:pitch],...> [extra]
param([string]$Pasta, [int]$Tam = 512, [string]$Lista = '0:0', [string]$Extra = '')
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
$args2 = @("$PSScriptRoot\elem-gravar.js", 'poses', $Pasta, "$Tam", $Lista)
if ($Extra) { $args2 += $Extra }
& $ele @args2 | Out-String
