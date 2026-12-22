# Roda o gravador do C360 no Electron escondido, sem ELECTRON_RUN_AS_NODE no ambiente.
# Uso: c3d-rodar.ps1 <modo> <args...>
$Ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
$antigo = $env:ELECTRON_RUN_AS_NODE
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
try { & $Ele "$PSScriptRoot\c360-gravar.js" @args 2>&1 | ForEach-Object { "$_" } | Where-Object { $_ -notmatch 'GPU process|gpu_init|Passthrough|DevTools' } | Select-Object -Last 3 | ForEach-Object { $_.Substring(0, [Math]::Min(1500, $_.Length)) } }
finally { if ($antigo) { $env:ELECTRON_RUN_AS_NODE = $antigo } }
