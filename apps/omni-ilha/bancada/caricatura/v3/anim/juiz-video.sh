#!/usr/bin/env bash
# juiz-video.sh — quadros extras de conferência e o vídeo lado a lado dos três protótipos (só lê os mp4)
set -e
F="C:/Users/wp.santos/AppData/Local/Microsoft/WinGet/Packages/Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe/ffmpeg-9.0.2-full_build/bin/ffmpeg.exe"
D="C:/Users/wp.santos/Documents/Omni/apps/omni-ilha/bancada/caricatura/v3/anim"
# quadros 30 (1 s), 105 (3,5 s, mouse) e 200 (6,7 s, falando): linha 1 = B1, 2 = B2, 3 = B3
"$F" -hide_banner -loglevel error -y -i "$D/b1.mp4" -i "$D/b2.mp4" -i "$D/b3.mp4" \
  -/filter_complex "$D/juiz-filtro-extras.txt" -frames:v 1 "$D/juiz-extras.png"
echo "extras ok"
"$F" -hide_banner -loglevel error -y -i "$D/b1.mp4" -i "$D/b2.mp4" -i "$D/b3.mp4" \
  -/filter_complex "$D/juiz-filtro-lado.txt" -c:v libx264 -crf 20 -preset medium -movflags +faststart -t 8 "$D/lado-a-lado.mp4"
echo "lado a lado ok"
