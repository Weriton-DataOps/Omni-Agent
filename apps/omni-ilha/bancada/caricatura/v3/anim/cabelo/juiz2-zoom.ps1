# Recorta o topo (cabelo) de cada mp4 em 6 instantes e monta uma tira ampliada por video (so le os mp4).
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
$sel = "select='eq(n\,30)+eq(n\,45)+eq(n\,105)+eq(n\,120)+eq(n\,200)+eq(n\,210)',crop=320:240:96:0,scale=480:360:flags=neighbor,tile=6x1"
foreach ($k in $videos.Keys) {
  $saida = $C + '\juiz2-zoom-' + $k + '.png'
  & $Ff -y -loglevel error -i $videos[$k] -vf $sel -frames:v 1 -fps_mode passthrough $saida
  Write-Output ($k + ' ' + $LASTEXITCODE)
}
