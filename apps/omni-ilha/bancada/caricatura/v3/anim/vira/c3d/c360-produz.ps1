# Produz c360.mp4, c360-tira.png e c360-folhas.png a partir do c360.html (gravação escondida quadro a quadro -> ffmpeg -> folhas).
# Uso: c360-produz.ps1 [pasta_quadros] [segundos=12]
param([string]$Quadros = '', [double]$Seg = 12)
$ErrorActionPreference = 'Stop'
$A = $PSScriptRoot
if (-not $Quadros) { $Quadros = Join-Path $A 'quadros360' }
$Poses = Join-Path $A 'poses360'
$Py = 'C:\Program Files\Python311\python.exe'
$Ff = 'C:\Users\wp.santos\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe'
foreach ($d in $Quadros, $Poses) { if (Test-Path $d) { Get-ChildItem $d -Filter '*.png' | Remove-Item -Confirm:$false } }
$ErrorActionPreference = 'Continue'   # o electron escreve ruído de GPU/cache no stderr
& "$A\c360-rodar.ps1" gravar $Quadros $Seg 30 768 | Select-String -Pattern 'FALHA|quadros' | ForEach-Object { $_.Line.Substring(0, [Math]::Min(200, $_.Line.Length)) }
$lista = '0,30,60,90,120,150,180,210,240,270,300,330,0:25,0:-25,90:25,90:-25,180:25,270:-25,45:20,315:-20'
& "$A\c360-rodar.ps1" poses $Poses 512 $lista 2 | Select-String -Pattern 'FALHA|poses' | ForEach-Object { $_.Line.Substring(0, [Math]::Min(200, $_.Line.Length)) }
$ErrorActionPreference = 'Stop'
$n = @(Get-ChildItem $Quadros -Filter '*.png').Count
if ($n -lt [int]($Seg * 30)) { throw "gravação incompleta: $n quadros" }
& $Ff -y -loglevel error -framerate 30 -i "$Quadros\%04d.png" -vf "format=yuv420p" -c:v libx264 -crf 17 -preset slow -movflags +faststart "$A\c360.mp4"
if ($LASTEXITCODE) { throw 'ffmpeg' }
# tira: 10 momentos do roteiro (frente, cima, baixo, antecipa, giro 90/180/270, assenta, vira e segura, assenta)
$tTira = 0.8, 2.4, 3.6, 4.6, 5.9, 6.6, 7.3, 8.9, 10.6, 11.9
$tira = $tTira | ForEach-Object { Join-Path $Quadros ('{0:D4}.png' -f ([int][Math]::Round($_ * 30) + 1)) }
& $Py -E -P "$A\c3d-folha.py" "$A\c360-tira.png" 10 384 @tira
if ($LASTEXITCODE) { throw 'tira' }
& $Py -E -P "$A\c360-folhas.py" "$A\c360-folhas.png" $Poses $Quadros
if ($LASTEXITCODE) { throw 'folhas' }
Get-Item "$A\c360.mp4", "$A\c360-tira.png", "$A\c360-folhas.png" | ForEach-Object { '{0} {1:N0} KB' -f $_.Name, ($_.Length / 1KB) }
