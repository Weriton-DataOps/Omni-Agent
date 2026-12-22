# Monta elem.html e tira uma rodada de poses numa pasta, com folha de contato (f.png).
#   rodada.ps1 <pasta> [lista=0:0,45:0,90:0,135:0,180:0,270:0] [extra] [tam=400]
param([string]$Pasta, [string]$Lista = '0:0,45:0,90:0,135:0,180:0,270:0', [string]$Extra = '', [int]$Tam = 400)
$py = 'C:\Program Files\Python311\python.exe'
& $py -E -P "$PSScriptRoot\elem-monta.py" $PSScriptRoot | Out-Null
& "$PSScriptRoot\poses.ps1" $Pasta $Tam $Lista $Extra
$imgs = foreach ($g in $Lista.Split(',')) { $y, $p = $g.Split(':'); if (-not $p) { $p = '0' }; "$Pasta\pose_${y}p$p.png=$g" }
& $py -E -P "$PSScriptRoot\folha.py" "$Pasta\f.png" $Tam @imgs
