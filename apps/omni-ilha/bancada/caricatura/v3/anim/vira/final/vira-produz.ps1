# Produz vira.html, vira.mp4 e vira-tira.png (camadas -> html -> gravação escondida -> ffmpeg -> tira).
# Uso: vira-produz.ps1 [-PularCamadas] [-SoHtml]
param([switch]$PularCamadas, [switch]$SoHtml)
$ErrorActionPreference = 'Stop'
$A = $PSScriptRoot
$Py = 'C:\Program Files\Python311\python.exe'
$Ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
$Ff = 'C:\Users\wp.santos\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe'
$Q = "$A\quadros"
if (-not $PularCamadas) { & $Py -E -P "$A\vira-camadas.py" $A; if ($LASTEXITCODE) { throw 'camadas' } }
& $Py -E -P "$A\vira-monta.py" $A 640; if ($LASTEXITCODE) { throw 'monta' }
if ($SoHtml) { return }
if (Test-Path $Q) { Get-ChildItem $Q -Filter '*.png' | Remove-Item -Confirm:$false }
$antigo = $env:ELECTRON_RUN_AS_NODE
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
try {
  & $Ele "$A\vira-gravar.js" gravar $Q 10 30 768 | Select-Object -Last 1
} finally { if ($antigo) { $env:ELECTRON_RUN_AS_NODE = $antigo } }
& $Ff -y -loglevel error -framerate 30 -i "$Q\%04d.png" -vf "format=yuv420p" -c:v libx264 -crf 16 -preset slow -movflags +faststart "$A\vira.mp4"
if ($LASTEXITCODE) { throw 'ffmpeg' }
& $Py -E -P "$A\vira-tira.py" $Q "$A\vira-tira.png"; if ($LASTEXITCODE) { throw 'tira' }
Get-Item "$A\vira.html", "$A\vira.mp4", "$A\vira-tira.png" | ForEach-Object { '{0} {1:N0} KB' -f $_.Name, ($_.Length / 1KB) }
