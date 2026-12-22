# Produz base25.html, base25.mp4 e base25-tira.png (camadas -> html -> gravação escondida -> ffmpeg -> tira).
# Uso: base25-produz.ps1 <pasta_quadros_temporaria>
param([string]$Quadros)
$ErrorActionPreference = 'Stop'
$A = $PSScriptRoot
$Py = 'C:\Program Files\Python311\python.exe'
$Ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
$Ff = 'C:\Users\wp.santos\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe'
& $Py -E -P "$A\base25-camadas.py" $A; if ($LASTEXITCODE) { throw 'camadas' }
& $Py -E -P "$A\base25-monta.py" $A 640; if ($LASTEXITCODE) { throw 'monta' }
if (Test-Path $Quadros) { Get-ChildItem $Quadros -Filter '*.png' | Remove-Item -Confirm:$false }
$antigo = $env:ELECTRON_RUN_AS_NODE
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
try {
  & $Ele "$A\base25-gravar.js" gravar $Quadros 10 30 768 | Select-Object -Last 1
} finally { if ($antigo) { $env:ELECTRON_RUN_AS_NODE = $antigo } }
& $Ff -y -loglevel error -framerate 30 -i "$Quadros\%04d.png" -vf "format=yuv420p" -c:v libx264 -crf 17 -preset slow -movflags +faststart "$A\base25.mp4"
if ($LASTEXITCODE) { throw 'ffmpeg' }
# tira: frente 0,6 s | meio do giro p/ esquerda 1,75 s | pico esquerda 3,0 s | meio da travessia 4,2 s | pico direita 5,6 s | meio da volta 6,85 s
$q = 19, 53, 91, 127, 169, 206 | ForEach-Object { "$Quadros\{0:D4}.png" -f $_ }
& $Ff -y -loglevel error -i $q[0] -i $q[1] -i $q[2] -i $q[3] -i $q[4] -i $q[5] -filter_complex "[0]crop=520:700:124:40[a];[1]crop=520:700:124:40[b];[2]crop=520:700:124:40[c];[3]crop=520:700:124:40[d];[4]crop=520:700:124:40[e];[5]crop=520:700:124:40[f];[a][b][c][d][e][f]hstack=inputs=6" "$A\base25-tira.png"
if ($LASTEXITCODE) { throw 'tira' }
Get-Item "$A\base25.html", "$A\base25.mp4", "$A\base25-tira.png" | ForEach-Object { '{0} {1:N0} KB' -f $_.Name, ($_.Length / 1KB) }
