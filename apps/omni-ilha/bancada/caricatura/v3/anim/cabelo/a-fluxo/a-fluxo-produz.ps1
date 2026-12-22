# Produz a-fluxo.html, a-fluxo.mp4, a-fluxo-quadros.png e a-fluxo-tira-fina.png
# (mapa de fluxo -> html -> gravação escondida quadro a quadro -> ffmpeg -> tiras).
# Uso: a-fluxo-produz.ps1 <pasta_quadros_temporaria>
param([string]$Quadros)
$ErrorActionPreference = 'Stop'
$A = $PSScriptRoot
$Py = 'C:\Program Files\Python311\python.exe'
$Ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
$Ff = 'C:\Users\wp.santos\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe'
& $Py -E -P "$A\a-fluxo-prep.py" $A; if ($LASTEXITCODE) { throw 'prep' }
& $Py -E -P "$A\a-fluxo-monta.py" $A 640; if ($LASTEXITCODE) { throw 'monta' }
if (Test-Path $Quadros) { Get-ChildItem $Quadros -Filter '*.png' | Remove-Item -Confirm:$false }
$antigo = $env:ELECTRON_RUN_AS_NODE
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
try {
  & $Ele "$A\a-fluxo-gravar.js" gravar $Quadros 8 30 512 | Select-Object -Last 1 | ForEach-Object { $_.Substring(0, [Math]::Min(300, $_.Length)) }
} finally { if ($antigo) { $env:ELECTRON_RUN_AS_NODE = $antigo } }
& $Ff -y -loglevel error -framerate 30 -i "$Quadros\%04d.png" -vf "scale=512:512:flags=lanczos,format=yuv420p" -c:v libx264 -crf 17 -preset slow -movflags +faststart "$A\a-fluxo.mp4"
if ($LASTEXITCODE) { throw 'ffmpeg' }
# tira: 0 s, 2 s, 4 s, 7 s -> quadros 1, 61, 121, 211
& $Ff -y -loglevel error -i "$Quadros\0001.png" -i "$Quadros\0061.png" -i "$Quadros\0121.png" -i "$Quadros\0211.png" -filter_complex "[0][1][2][3]hstack=inputs=4" "$A\a-fluxo-quadros.png"
if ($LASTEXITCODE) { throw 'tira' }
# tira fina: 6 quadros a cada 1/6 s a partir de 1 s -> quadros 31, 36, 41, 46, 51, 56
& $Ff -y -loglevel error -i "$Quadros\0031.png" -i "$Quadros\0036.png" -i "$Quadros\0041.png" -i "$Quadros\0046.png" -i "$Quadros\0051.png" -i "$Quadros\0056.png" -filter_complex "[0][1][2][3][4][5]hstack=inputs=6" "$A\a-fluxo-tira-fina.png"
if ($LASTEXITCODE) { throw 'tira fina' }
Get-Item "$A\a-fluxo.html", "$A\a-fluxo.mp4", "$A\a-fluxo-quadros.png", "$A\a-fluxo-tira-fina.png" | ForEach-Object { '{0} {1:N0} KB' -f $_.Name, ($_.Length / 1KB) }
