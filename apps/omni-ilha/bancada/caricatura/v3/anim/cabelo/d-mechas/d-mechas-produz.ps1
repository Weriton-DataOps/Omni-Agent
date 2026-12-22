# Produz d-mechas.html, d-mechas.mp4, d-mechas-quadros.png e d-mechas-tira-fina.png.
# Uso: d-mechas-produz.ps1 <pasta_quadros_temporaria> [pular_segmentacao]
param([string]$Quadros, [string]$PularSeg = '')
$ErrorActionPreference = 'Stop'
$D = $PSScriptRoot
$B2 = (Resolve-Path "$D\..\..").Path
$Py = 'C:\Program Files\Python311\python.exe'
$Ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
$Ff = 'C:\Users\wp.santos\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe'
if (-not $PularSeg) { & $Py -E -P "$D\d-mechas-segmenta.py" $B2 $D; if ($LASTEXITCODE) { throw 'segmenta' } }
& $Py -E -P "$D\d-mechas-monta.py" $B2 $D 640; if ($LASTEXITCODE) { throw 'monta' }
if (Test-Path $Quadros) { Get-ChildItem $Quadros -Filter '*.png' | Remove-Item -Confirm:$false }
$antigo = $env:ELECTRON_RUN_AS_NODE
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
try {
  & $Ele "$D\d-mechas-gravar.js" gravar $Quadros 8 30 512 | Select-Object -Last 1 | ForEach-Object { $_.Substring(0, [Math]::Min(300, $_.Length)) }
} finally { if ($antigo) { $env:ELECTRON_RUN_AS_NODE = $antigo } }
& $Ff -y -loglevel error -framerate 30 -i "$Quadros\%04d.png" -vf "scale=512:512:flags=lanczos,format=yuv420p" -c:v libx264 -crf 17 -preset slow -movflags +faststart "$D\d-mechas.mp4"
if ($LASTEXITCODE) { throw 'ffmpeg' }
# tira: 0 s, 2 s, 4 s, 7 s -> quadros 1, 61, 121, 211
& $Ff -y -loglevel error -i "$Quadros\0001.png" -i "$Quadros\0061.png" -i "$Quadros\0121.png" -i "$Quadros\0211.png" -filter_complex "[0][1][2][3]hstack=inputs=4" "$D\d-mechas-quadros.png"
if ($LASTEXITCODE) { throw 'tira' }
# tira fina: 6 quadros seguidos a cada 1/6 s a partir de 1 s -> quadros 31, 36, 41, 46, 51, 56
& $Ff -y -loglevel error -i "$Quadros\0031.png" -i "$Quadros\0036.png" -i "$Quadros\0041.png" -i "$Quadros\0046.png" -i "$Quadros\0051.png" -i "$Quadros\0056.png" -filter_complex "[0][1][2][3][4][5]hstack=inputs=6" "$D\d-mechas-tira-fina.png"
if ($LASTEXITCODE) { throw 'tira fina' }
Get-Item "$D\d-mechas.html", "$D\d-mechas.mp4", "$D\d-mechas-quadros.png", "$D\d-mechas-tira-fina.png" | ForEach-Object { '{0} {1:N0} KB' -f $_.Name, ($_.Length / 1KB) }