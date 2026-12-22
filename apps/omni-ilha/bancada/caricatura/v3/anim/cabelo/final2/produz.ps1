# Produz final2.html, final2.mp4, final2-quadros.png, final2-tira-fina.png e estados.png.
# Uso: produz.ps1 <pasta_quadros_temporaria> [so_estados]
param([string]$Quadros, [string]$SoEstados = '')
$ErrorActionPreference = 'Stop'
$D = $PSScriptRoot
$B2 = (Resolve-Path "$D\..\..").Path
$Py = 'C:\Program Files\Python311\python.exe'
$Ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
$Ff = 'C:\Users\wp.santos\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe'
& $Py -E -P "$D\emissores.py" $B2 $D; if ($LASTEXITCODE) { throw 'emissores' }
& $Py -E -P "$D\monta.py" $B2 $D 640; if ($LASTEXITCODE) { throw 'monta' }
New-Item -ItemType Directory -Force $Quadros | Out-Null
$antigo = $env:ELECTRON_RUN_AS_NODE
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
try {
  # um quadro de cada estado (modo foto, janela escondida), t = 2,5 s sem mouse
  $fotos = @()
  foreach ($e in 'normal', 'pensando', 'falando', 'erro') {
    $f = "$Quadros\estado-$e.png"
    & $Ele "$D\gravar.js" foto $f $e 2.5 | Out-Null
    if (-not (Test-Path $f)) { throw "foto $e" }
    $fotos += $f
  }
  & $Ff -y -loglevel error -i $fotos[0] -i $fotos[1] -i $fotos[2] -i $fotos[3] -filter_complex "[0][1][2][3]hstack=inputs=4" "$D\estados.png"
  if ($LASTEXITCODE) { throw 'estados' }
  if (-not $SoEstados) {
    Get-ChildItem $Quadros -Filter '0*.png' | Remove-Item -Confirm:$false
    & $Ele "$D\gravar.js" gravar $Quadros 8 30 512 | Select-Object -Last 1 | ForEach-Object { $_.Substring(0, [Math]::Min(300, $_.Length)) }
  }
} finally { if ($antigo) { $env:ELECTRON_RUN_AS_NODE = $antigo } }
if ($SoEstados) { return }
& $Ff -y -loglevel error -framerate 30 -i "$Quadros\%04d.png" -vf "scale=512:512:flags=lanczos,format=yuv420p" -c:v libx264 -crf 17 -preset slow -movflags +faststart "$D\final2.mp4"
if ($LASTEXITCODE) { throw 'ffmpeg' }
# tira: 0 s, 2 s, 4 s, 7 s -> quadros 1, 61, 121, 211
& $Ff -y -loglevel error -i "$Quadros\0001.png" -i "$Quadros\0061.png" -i "$Quadros\0121.png" -i "$Quadros\0211.png" -filter_complex "[0][1][2][3]hstack=inputs=4" "$D\final2-quadros.png"
if ($LASTEXITCODE) { throw 'tira' }
# tira fina: 6 quadros seguidos a cada 1/6 s a partir de 1 s -> quadros 31, 36, 41, 46, 51, 56
& $Ff -y -loglevel error -i "$Quadros\0031.png" -i "$Quadros\0036.png" -i "$Quadros\0041.png" -i "$Quadros\0046.png" -i "$Quadros\0051.png" -i "$Quadros\0056.png" -filter_complex "[0][1][2][3][4][5]hstack=inputs=6" "$D\final2-tira-fina.png"
if ($LASTEXITCODE) { throw 'tira fina' }
Get-Item "$D\final2.html", "$D\final2.mp4", "$D\final2-quadros.png", "$D\final2-tira-fina.png", "$D\estados.png" | ForEach-Object { '{0} {1:N0} KB' -f $_.Name, ($_.Length / 1KB) }
