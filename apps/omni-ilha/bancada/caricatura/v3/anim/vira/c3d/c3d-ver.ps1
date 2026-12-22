# Renderiza poses do c3d.html (Electron escondido) e monta a folha de inspeÃ§Ã£o prova\ver-<nome>.png
# Uso: c3d-ver.ps1 <nome> [yaws='0,-35,-71,71,35,180'] [tam=512] [t=2]
param([string]$Nome = 'v', [string]$Yaws = '0,-35,-71,71,35,180', [int]$Tam = 512, [double]$T = 2)
$A = $PSScriptRoot
$Py = 'C:\Program Files\Python311\python.exe'
$pasta = Join-Path $A "prova\$Nome"
& $Py -E -P "$A\c3d-monta.py"
if (Test-Path $pasta) { Get-ChildItem $pasta -Filter '*.png' | Remove-Item -Confirm:$false }
& "$A\c3d-rodar.ps1" poses $pasta $Tam $Yaws $T
& $Py -E -P "$A\c3d-ver.py" $Nome $Yaws
