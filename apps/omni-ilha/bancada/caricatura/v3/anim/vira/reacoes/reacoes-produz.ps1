# reacoes-produz.ps1 - refaz tudo de vira\reacoes a partir de reacoes-modelo.html + reacoes.json
#   monta -> prova de identidade (normal == curto.mp4 byte a byte) -> grade -> catalogo -> emanatas
# Uso: powershell -NoProfile -File reacoes-produz.ps1 [-Etapas monta,identidade,grade,emanata] [-Trabalho <pasta>]
# Janela escondida (o gravador usa show:false). Mata so o que lanca: nada, ele espera cada electron sair.
param(
  [string[]]$Etapas = @('monta', 'identidade', 'grade', 'emanata'),
  [string]$Trabalho = (Join-Path $env:TEMP 'omni-reacoes-trabalho')
)
$ErrorActionPreference = 'Stop'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$X = $PSScriptRoot
$Ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
$Ff = 'C:\Users\wp.santos\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe'
$Py = 'C:\Program Files\Python311\python.exe'
$CURTO_SHA1 = 'C0384B40FD59FF54C26DC252E4F5DF4B8F1A6583'
$J = Get-Content (Join-Path $X 'reacoes.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$nomes = @($J.reacoes.PSObject.Properties.Name)
$rotulos = @($nomes | ForEach-Object { if ($J.reacoes.$_.rotulo) { $J.reacoes.$_.rotulo } else { $_ } })
$tipos = @($J.emanatas.PSObject.Properties.Name)
New-Item -ItemType Directory -Force $Trabalho | Out-Null

function Grava([string]$dir, [string]$seg, [string]$tam, [string]$q) {
  if (Test-Path $dir) { Remove-Item $dir -Recurse -Force -Confirm:$false }
  & $Ele (Join-Path $X 'reacoes-gravar.js') gravar $dir $seg 30 $tam $q 2>$null | Select-Object -Last 1
}
function Codifica([string]$dir, [string]$mp4, [string]$crf) {
  & $Ff -y -loglevel error -framerate 30 -i (Join-Path $dir '%04d.png') -vf 'format=yuv420p' -c:v libx264 -crf $crf -preset slow -pix_fmt yuv420p -movflags +faststart $mp4
}

if ($Etapas -contains 'monta') { & $Py -E -P (Join-Path $X 'reacoes-monta.py') $X }

if ($Etapas -contains 'identidade') {
  # mesmo comando do curto: 12 s, 30 fps, 720 px, crf 17. Sem estado e com estado=normal.
  foreach ($caso in @(@('id-padrao', '-'), @('id-normal', 'estado=normal'))) {
    $d = Join-Path $Trabalho $caso[0]
    Grava $d 12 720 $caso[1]
    $mp4 = Join-Path $Trabalho ($caso[0] + '.mp4')
    Codifica $d $mp4 17
    $h = (Get-FileHash $mp4 -Algorithm SHA1).Hash
    $ok = if ($h -eq $CURTO_SHA1) { 'IGUAL ao curto.mp4' } else { 'DIFERENTE do curto.mp4' }
    '{0}: {1} bytes sha1 {2} -> {3}' -f $caso[0], (Get-Item $mp4).Length, $h, $ok
    if ($h -ne $CURTO_SHA1) { throw 'identidade quebrou: o normal nao e mais o curto' }
  }
}

if ($Etapas -contains 'grade') {
  # cada reacao em ?ciclo=<nome>: normal -> reacao (0,5 a 3,0 s) -> normal, laco de 4 s, 12 s
  $R = Join-Path $Trabalho 'grade'
  foreach ($n in $nomes) { Grava (Join-Path $R $n) 12 480 ('ciclo=' + $n) }
  $G = Join-Path $Trabalho 'grade-quadros'
  & $Py -E -P (Join-Path $X 'reacoes-folha.py') video $R $G 6 240 ($nomes -join ',') ($rotulos -join '|')
  Codifica $G (Join-Path $X 'reacoes-grade.mp4') 20
  # catalogo: o quadro de t = 2 s (pico da reacao dentro do ciclo)
  & $Py -E -P (Join-Path $X 'reacoes-folha.py') foto $R (Join-Path $X 'reacoes-catalogo.png') 6 240 ($nomes -join ',') 61 ($rotulos -join '|')
}

if ($Etapas -contains 'emanata') {
  # cada emanata em ?emanata=<tipo>: entra 0,4 s, laco, sai 3,2 s, de novo aos 4 s; a cabeca passeia em yaw/pitch
  $R = Join-Path $Trabalho 'emanata'
  foreach ($t in $tipos) { Grava (Join-Path $R $t) 8 480 ('emanata=' + $t) }
  $G = Join-Path $Trabalho 'emanata-quadros'
  & $Py -E -P (Join-Path $X 'reacoes-folha.py') video $R $G 6 240 ($tipos -join ',')
  Codifica $G (Join-Path $X 'reacoes-emanata.mp4') 20
  & $Py -E -P (Join-Path $X 'reacoes-folha.py') foto $R (Join-Path $X 'reacoes-emanata.png') 6 240 ($tipos -join ',') 61
}
'pronto. trabalho em ' + $Trabalho
