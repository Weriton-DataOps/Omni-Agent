# Produz curto.html, curto.mp4, curto-tira.png e curto-extremos.png (camadas -> html -> gravacao escondida -> ffmpeg -> folhas).
# Uso: curto-produz.ps1 <pasta_quadros_temporaria> [-SemCamadas]
param([string]$Quadros, [switch]$SemCamadas)
$ErrorActionPreference = 'Stop'
$A = $PSScriptRoot
$Py = 'C:\Program Files\Python311\python.exe'
$Ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
$Ff = 'C:\Users\wp.santos\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe'
if (-not $SemCamadas) { & $Py -E -P "$A\curto-camadas.py" $A; if ($LASTEXITCODE) { throw 'camadas' } }
& $Py -E -P "$A\curto-monta.py" $A 768; if ($LASTEXITCODE) { throw 'monta' }
if (Test-Path $Quadros) { Get-ChildItem $Quadros -Filter '*.png' | Remove-Item -Confirm:$false }
$Poses = Join-Path $Quadros 'poses'
$antigo = $env:ELECTRON_RUN_AS_NODE
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
try {
  & $Ele "$A\curto-gravar.js" gravar $Quadros 12 30 720 2>$null | Select-Object -Last 1
  & $Ele "$A\curto-gravar.js" poses $Poses 720 '-20:0,0:0,20:0,-20:12,0:12,20:12,-20:-12,0:-12,20:-12' 2>$null | Select-Object -Last 1
} finally { if ($antigo) { $env:ELECTRON_RUN_AS_NODE = $antigo } }
& $Ff -y -loglevel error -framerate 30 -i "$Quadros\%04d.png" -vf "format=yuv420p" -c:v libx264 -crf 17 -preset slow -pix_fmt yuv420p -movflags +faststart "$A\curto.mp4"
if ($LASTEXITCODE) { throw 'ffmpeg' }
& $Py -E -P "$A\curto-folhas.py" $Quadros $Poses $A 30; if ($LASTEXITCODE) { throw 'folhas' }
Get-Item "$A\curto.html", "$A\curto.mp4", "$A\curto-tira.png", "$A\curto-extremos.png" | ForEach-Object { '{0} {1:N0} KB' -f $_.Name, ($_.Length / 1KB) }
