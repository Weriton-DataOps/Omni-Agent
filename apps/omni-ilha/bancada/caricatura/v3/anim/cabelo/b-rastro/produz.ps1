# Produz b-rastro.html, b-rastro.mp4, b-rastro-quadros.png e b-rastro-tira-fina.png.
# Uso: produz.ps1 <pasta_quadros_temporaria>
param([string]$Quadros)
$ErrorActionPreference = 'Stop'
$A = $PSScriptRoot
$Py = 'C:\Program Files\Python311\python.exe'
$Ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
$Ff = 'C:\Users\wp.santos\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe'
& $Py -E -P "$A\monta.py" $A 640; if ($LASTEXITCODE) { throw 'monta' }
if (Test-Path $Quadros) { Get-ChildItem $Quadros -Filter '*.png' | Remove-Item -Confirm:$false }
$antigo = $env:ELECTRON_RUN_AS_NODE
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
try {
  & $Ele "$A\gravar.js" gravar $Quadros 8 30 512 | Select-Object -Last 1 | ForEach-Object { $_.Substring(0, [Math]::Min(300, $_.Length)) }
} finally { if ($antigo) { $env:ELECTRON_RUN_AS_NODE = $antigo } }
& $Ff -y -loglevel error -framerate 30 -i "$Quadros\%04d.png" -vf "scale=512:512:flags=lanczos,format=yuv420p" -c:v libx264 -crf 17 -preset slow -movflags +faststart "$A\b-rastro.mp4"
if ($LASTEXITCODE) { throw 'ffmpeg' }
# tira: 0 s, 2 s, 4 s, 7 s -> quadros 1, 61, 121, 211
& $Ff -y -loglevel error -i "$Quadros\0001.png" -i "$Quadros\0061.png" -i "$Quadros\0121.png" -i "$Quadros\0211.png" -filter_complex "[0][1][2][3]hstack=inputs=4" "$A\b-rastro-quadros.png"
if ($LASTEXITCODE) { throw 'tira' }
# tira fina: 6 quadros seguidos a cada 1/6 s a partir de 1 s -> t = 1,0 1,167 1,333 1,5 1,667 1,833 -> quadros 31 36 41 46 51 56
& $Ff -y -loglevel error -i "$Quadros\0031.png" -i "$Quadros\0036.png" -i "$Quadros\0041.png" -i "$Quadros\0046.png" -i "$Quadros\0051.png" -i "$Quadros\0056.png" -filter_complex "[0][1][2][3][4][5]hstack=inputs=6" "$A\b-rastro-tira-fina.png"
if ($LASTEXITCODE) { throw 'tira fina' }
Get-Item "$A\b-rastro.mp4", "$A\b-rastro-quadros.png", "$A\b-rastro-tira-fina.png" | ForEach-Object { '{0} {1:N0} KB' -f $_.Name, ($_.Length / 1KB) }
