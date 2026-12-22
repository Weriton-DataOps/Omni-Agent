# Produz rig.html, rig.mp4, rig-tira.png e rig-giro.png (camadas -> html -> gravação escondida -> ffmpeg -> folhas).
# Uso: rig-produz.ps1 <pasta_quadros_temporaria> [-SemCamadas]
param([string]$Quadros, [switch]$SemCamadas)
$ErrorActionPreference = 'Stop'
$A = $PSScriptRoot
$Py = 'C:\Program Files\Python311\python.exe'
$Ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
$Ff = 'C:\Users\wp.santos\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe'
if (-not $SemCamadas) { & $Py -E -P "$A\rig-camadas.py" $A; if ($LASTEXITCODE) { throw 'camadas' } }
& $Py -E -P "$A\rig-monta.py" $A 640; if ($LASTEXITCODE) { throw 'monta' }
if (Test-Path $Quadros) { Get-ChildItem $Quadros -Filter '*.png' | Remove-Item -Confirm:$false }
$antigo = $env:ELECTRON_RUN_AS_NODE
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
try {
  & $Ele "$A\rig-gravar.js" gravar $Quadros 9 30 768 2>$null | Select-Object -Last 1
} finally { if ($antigo) { $env:ELECTRON_RUN_AS_NODE = $antigo } }
& $Ff -y -loglevel error -framerate 30 -i "$Quadros\%04d.png" -vf "format=yuv420p" -c:v libx264 -crf 17 -preset slow -movflags +faststart "$A\rig.mp4"
if ($LASTEXITCODE) { throw 'ffmpeg' }
& $Py -E -P "$A\rig-folhas.py" $Quadros $A 30; if ($LASTEXITCODE) { throw 'folhas' }
Get-Item "$A\rig.html", "$A\rig.mp4", "$A\rig-tira.png", "$A\rig-giro.png" | ForEach-Object { '{0} {1:N0} KB' -f $_.Name, ($_.Length / 1KB) }
