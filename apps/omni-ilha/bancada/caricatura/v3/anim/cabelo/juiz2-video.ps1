# Monta comparativo.mp4: B2 atual + 4 variantes lado a lado, com rotulo (so le os mp4).
$Ff = 'C:\Users\wp.santos\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe'
$A = 'C:\Users\wp.santos\Documents\Omni\apps\omni-ilha\bancada\caricatura\v3\anim'
$C = $A + '\cabelo'
& $Ff -hide_banner -loglevel error -y -i ($A + '\b2.mp4') -i ($C + '\a-fluxo\a-fluxo.mp4') -i ($C + '\b-rastro\b-rastro.mp4') -i ($C + '\c-linguas\c-linguas.mp4') -i ($C + '\d-mechas\d-mechas.mp4') -/filter_complex ($C + '\juiz2-filtro-lado.txt') -c:v libx264 -crf 20 -preset medium -movflags +faststart -t 8 ($C + '\comparativo.mp4')
Write-Output ('ffmpeg ' + $LASTEXITCODE)
& $Ff -hide_banner -loglevel error -y -ss 7 -i ($C + '\comparativo.mp4') -frames:v 1 ($C + '\juiz2-comparativo-7s.png')
Get-Item ($C + '\comparativo.mp4') | ForEach-Object { $_.Name + ' ' + [int]($_.Length / 1KB) + ' KB' }
