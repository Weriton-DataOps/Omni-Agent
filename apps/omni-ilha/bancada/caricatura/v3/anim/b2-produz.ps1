# Produz b2.html, b2.mp4 e b2-quadros.png (camadas -> html -> gravação escondida -> ffmpeg -> tira).
# Uso: b2-produz.ps1 <pasta_quadros_temporaria> [pular_camadas]
param([string]$Quadros, [string]$PularCamadas = '')
$ErrorActionPreference = 'Stop'
$A = $PSScriptRoot
$Py = 'C:\Program Files\Python311\python.exe'
$Ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
$Ff = 'C:\Users\wp.santos\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe'
if (-not $PularCamadas) { & $Py -E -P "$A\b2-camadas.py" "$A\b2-arte.png" $A; if ($LASTEXITCODE) { throw 'camadas' } }
& $Py -E -P "$A\b2-monta.py" $A 640; if ($LASTEXITCODE) { throw 'monta' }
if (Test-Path $Quadros) { Get-ChildItem $Quadros -Filter '*.png' | Remove-Item -Confirm:$false }
$antigo = $env:ELECTRON_RUN_AS_NODE
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
try {
  & $Ele "$A\b2-gravar.js" gravar $Quadros 8 30 512 | Select-Object -Last 1 | ForEach-Object { $_.Substring(0, [Math]::Min(300, $_.Length)) }
} finally { if ($antigo) { $env:ELECTRON_RUN_AS_NODE = $antigo } }
& $Ff -y -loglevel error -framerate 30 -i "$Quadros\%04d.png" -vf "scale=512:512:flags=lanczos,format=yuv420p" -c:v libx264 -crf 17 -preset slow -movflags +faststart "$A\b2.mp4"
if ($LASTEXITCODE) { throw 'ffmpeg' }
# tira: 0 s, 2 s, 4 s, 7 s -> quadros 1, 61, 121, 211
& $Ff -y -loglevel error -i "$Quadros\0001.png" -i "$Quadros\0061.png" -i "$Quadros\0121.png" -i "$Quadros\0211.png" -filter_complex "[0][1][2][3]hstack=inputs=4" "$A\b2-quadros.png"
if ($LASTEXITCODE) { throw 'tira' }
Get-Item "$A\b2.mp4", "$A\b2-quadros.png" | ForEach-Object { '{0} {1:N0} KB' -f $_.Name, ($_.Length / 1KB) }
