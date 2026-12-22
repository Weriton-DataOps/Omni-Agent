# Produz rig2.html, rig2.mp4, rig2-tira.png e rig2-folhas.png (camadas -> html -> gravação escondida -> ffmpeg -> folhas).
# Uso: rig2-produz.ps1 <pasta_quadros_temporaria> [-SemCamadas] [-SemPoses]
param([string]$Quadros, [switch]$SemCamadas, [switch]$SemPoses, [double]$Aperto = 0.14, [double]$Rolo0 = 0)
$ErrorActionPreference = 'Stop'
$A = $PSScriptRoot
$Py = 'C:\Program Files\Python311\python.exe'
$Ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
$Ff = 'C:\Users\wp.santos\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe'
$Poses = Join-Path $Quadros 'poses'
if (-not $SemCamadas) {
  $env:RIG2_APERTO = [string]$Aperto
  try { & $Py -E -P "$A\rig2-camadas.py" $A; if ($LASTEXITCODE) { throw 'camadas' } } finally { Remove-Item Env:RIG2_APERTO -ErrorAction SilentlyContinue }
}
$env:RIG2_ROLO0 = [string]$Rolo0
try { & $Py -E -P "$A\rig2-monta.py" $A 640; if ($LASTEXITCODE) { throw 'monta' } } finally { Remove-Item Env:RIG2_ROLO0 -ErrorAction SilentlyContinue }
if (Test-Path $Quadros) { Get-ChildItem $Quadros -Filter '*.png' | Remove-Item -Confirm:$false }
$antigo = $env:ELECTRON_RUN_AS_NODE
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
try {
  & $Ele "$A\rig2-gravar.js" gravar $Quadros 12 30 768 2>$null | Select-Object -Last 1
  if (-not $SemPoses) {
    $lista = foreach ($p in 18, 9, 0, -9, -18) { foreach ($g in -30, -15, 0, 15, 30) { "$g/$p" } }
    & $Ele "$A\rig2-gravar.js" poses $Poses 512 ($lista -join ',') 2>$null | Select-Object -Last 1
  }
} finally { if ($antigo) { $env:ELECTRON_RUN_AS_NODE = $antigo } }
& $Ff -y -loglevel error -framerate 30 -i "$Quadros\%04d.png" -vf "format=yuv420p" -c:v libx264 -crf 17 -preset slow -movflags +faststart "$A\rig2.mp4"
if ($LASTEXITCODE) { throw 'ffmpeg' }
& $Py -E -P "$A\rig2-folhas.py" $Quadros $Poses $A 30 18; if ($LASTEXITCODE) { throw 'folhas' }
Get-Item "$A\rig2.html", "$A\rig2.mp4", "$A\rig2-tira.png", "$A\rig2-folhas.png" | ForEach-Object { '{0} {1:N0} KB' -f $_.Name, ($_.Length / 1KB) }
