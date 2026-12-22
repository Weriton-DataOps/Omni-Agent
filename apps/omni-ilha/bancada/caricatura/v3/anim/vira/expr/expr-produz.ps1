# Produz as entregas das expressoes: expr.html -> quadros do ?demo (janela escondida) -> rotulos e folhas -> expr.mp4
# Uso: powershell -NoProfile -File expr-produz.ps1 <pasta_temporaria>
param([Parameter(Mandatory = $true)][string]$Tmp)
$ErrorActionPreference = 'Stop'
$X = $PSScriptRoot
$Py = 'C:\Program Files\Python311\python.exe'
$Ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
$Ff = 'C:\Users\wp.santos\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$Q = Join-Path $Tmp 'demo'; $R = Join-Path $Tmp 'demo-rot'
foreach ($p in @($Q, $R)) { if (Test-Path $p) { Remove-Item $p -Recurse -Force -Confirm:$false } }
& $Py -E -P (Join-Path $X 'expr-monta.py') $X
& $Ele (Join-Path $X 'expr-gravar.js') gravar $Q 32 30 720 demo 2>$null | Select-Object -Last 1
& $Py -E -P (Join-Path $X 'expr-folhas.py') $Q $R $X
& $Ff -y -loglevel error -framerate 30 -i (Join-Path $R '%04d.png') -fps_mode passthrough -vf 'format=yuv420p' -c:v libx264 -crf 17 -preset slow -pix_fmt yuv420p -movflags +faststart (Join-Path $X 'expr.mp4')
'expr.mp4 {0} bytes' -f (Get-Item (Join-Path $X 'expr.mp4')).Length
