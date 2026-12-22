# Fotos rapidas de teste (janela escondida): monta o html e fotografa estados num instante.
# Uso: fotos.ps1 <pasta_saida> [t=2]
param([string]$Saida, [string]$T = '2')
$ErrorActionPreference = 'Stop'
$C = $PSScriptRoot
$Py = 'C:\Program Files\Python311\python.exe'
$Ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
$Ff = 'C:\Users\wp.santos\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe'
New-Item -ItemType Directory -Force $Saida | Out-Null
& $Py -E -P "$C\molde.py" $C; if ($LASTEXITCODE) { throw 'molde' }
& $Py -E -P "$C\monta.py" $C 640; if ($LASTEXITCODE) { throw 'monta' }
$antigo = $env:ELECTRON_RUN_AS_NODE
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$lista = @()
try {
  foreach ($e in 'normal', 'pensando', 'falando', 'erro') {
    $arq = Join-Path $Saida ('foto-' + $e + '.png')
    & $Ele "$C\gravar.js" foto $arq $e $T | Out-Null   # o pipe faz o PowerShell esperar o Electron (app de janela)
    $lista += $arq
  }
} finally { if ($antigo) { $env:ELECTRON_RUN_AS_NODE = $antigo } }
$ent = @(); foreach ($l in $lista) { $ent += '-i'; $ent += $l }
& $Ff -y -loglevel error @ent -filter_complex 'hstack=inputs=4' (Join-Path $Saida 'fotos.png')
'feito'
