# 8 quadros seguidos a cada 2 quadros (1/15 s) do topo de cada mp4, a partir do quadro dado (so le os mp4).
param([int]$Ini = 60, [string]$Sufixo = 'seq')
$Ff = 'C:\Users\wp.santos\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe'
$A = 'C:\Users\wp.santos\Documents\Omni\apps\omni-ilha\bancada\caricatura\v3\anim'
$C = $A + '\cabelo'
$videos = [ordered]@{
  'b2'        = $A + '\b2.mp4'
  'a-fluxo'   = $C + '\a-fluxo\a-fluxo.mp4'
  'b-rastro'  = $C + '\b-rastro\b-rastro.mp4'
  'c-linguas' = $C + '\c-linguas\c-linguas.mp4'
  'd-mechas'  = $C + '\d-mechas\d-mechas.mp4'
}
$termos = @()
for ($i = 0; $i -lt 8; $i++) { $termos += ('eq(n\,' + ($Ini + 2 * $i) + ')') }
$expr = $termos -join '+'
$sel = "select='" + $expr + "',crop=300:230:106:0,tile=8x1"
$entradas = @()
foreach ($k in $videos.Keys) {
  $saida = $C + '\juiz2-' + $Sufixo + '-' + $k + '.png'
  & $Ff -y -loglevel error -i $videos[$k] -vf $sel -frames:v 1 -fps_mode passthrough $saida
  $entradas += '-i'; $entradas += $saida
}
$todos = $C + '\juiz2-' + $Sufixo + '.png'
& $Ff -y -loglevel error @entradas -filter_complex '[0][1][2][3][4]vstack=inputs=5' $todos
Write-Output ('ok ' + $LASTEXITCODE)
