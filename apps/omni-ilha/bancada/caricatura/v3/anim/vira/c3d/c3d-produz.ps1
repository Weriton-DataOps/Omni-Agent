# Produz c3d.mp4, c3d-tira.png e c3d-giro.png a partir do c3d.html (gravação escondida quadro a quadro -> ffmpeg -> folhas).
# Uso: c3d-produz.ps1 [pasta_quadros] [segundos=9.5]
param([string]$Quadros = '', [double]$Seg = 9.5)
$ErrorActionPreference = 'Stop'
$A = $PSScriptRoot
if (-not $Quadros) { $Quadros = Join-Path $A 'quadros' }
$Py = 'C:\Program Files\Python311\python.exe'
$Ff = 'C:\Users\wp.santos\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe'
& $Py -E -P "$A\c3d-monta.py"   # c3d.html sai sempre do c3d-fonte.html atual
if (Test-Path $Quadros) { Get-ChildItem $Quadros -Filter '*.png' | Remove-Item -Confirm:$false }
$ErrorActionPreference = 'Continue'   # o electron escreve ruído de GPU/cache no stderr
& "$A\c3d-rodar.ps1" gravar $Quadros $Seg 30 768
$ErrorActionPreference = 'Stop'
$n = @(Get-ChildItem $Quadros -Filter '*.png').Count
if ($n -lt [int]($Seg * 30)) { throw "gravação incompleta: $n quadros" }
& $Ff -y -loglevel error -framerate 30 -i "$Quadros\%04d.png" -vf "format=yuv420p" -c:v libx264 -crf 17 -preset slow -movflags +faststart "$A\c3d.mp4"
if ($LASTEXITCODE) { throw 'ffmpeg' }
# tira: 10 quadros espalhados pelo roteiro (frente, antecipação, virada, segura, travessia, segura, volta, assenta)
$tTira = 0.5, 1.3, 1.9, 2.6, 4.3, 4.6, 4.9, 6.2, 7.5, 9.0
$tira = $tTira | ForEach-Object { Join-Path $Quadros ('{0:D4}.png' -f ([int][Math]::Round($_ * 30) + 1)) }
& $Py -E -P "$A\c3d-folha.py" "$A\c3d-tira.png" 10 384 @tira
if ($LASTEXITCODE) { throw 'tira' }
# giro: 24 quadros SEGUIDOS da travessia esquerda -> direita (t = 4,33 s a 5,10 s)
$giro = 0..23 | ForEach-Object { Join-Path $Quadros ('{0:D4}.png' -f (131 + $_)) }
& $Py -E -P "$A\c3d-folha.py" "$A\c3d-giro.png" 6 320 @giro
if ($LASTEXITCODE) { throw 'giro' }
Get-Item "$A\c3d.mp4", "$A\c3d-tira.png", "$A\c3d-giro.png" | ForEach-Object { '{0} {1:N0} KB' -f $_.Name, ($_.Length / 1KB) }
