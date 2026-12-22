# Resume juiz2-custo.json: media das 2 rodadas por pagina e excedente sobre juiz-vazio (100 = um nucleo).
$C = $PSScriptRoot
$j = Get-Content ($C + '\juiz2-custo.json') -Raw -Encoding utf8 | ConvertFrom-Json
$acc = @{}
foreach ($r in $j.rodadas) { foreach ($p in $r) {
  if (-not $acc.ContainsKey($p.pagina)) { $acc[$p.pagina] = New-Object System.Collections.ArrayList }
  [void]$acc[$p.pagina].Add($p)
} }
function media($lista, $bloco, $campo) { ($lista | ForEach-Object { $_.$bloco.cpuPctDeUmNucleo.$campo } | Measure-Object -Average).Average }
$base = $acc['juiz-vazio.html']
$bRep = media $base 'repouso' 'total'; $bAtv = media $base 'ativo' 'total'
foreach ($k in $acc.Keys) {
  $l = $acc[$k]
  $rep = media $l 'repouso' 'total'; $atv = media $l 'ativo' 'total'
  $rr = ($l | ForEach-Object { $_.repouso.cpuPctDeUmNucleo.render } | Measure-Object -Average).Average
  $gg = ($l | ForEach-Object { $_.repouso.cpuPctDeUmNucleo.gpu } | Measure-Object -Average).Average
  $vals = ($l | ForEach-Object { $_.repouso.cpuPctDeUmNucleo.total }) -join '/'
  $fps = ($l | ForEach-Object { $_.repouso.fps }) -join '/'
  $fpsA = ($l | ForEach-Object { $_.ativo.fps }) -join '/'
  $mem = ($l | ForEach-Object { $_.repouso.memMB.gpuWS }) -join '/'
  '{0,-16} repouso {1,6:N2} (rodadas {2}) exc {3,6:N2} | ativo {4,6:N2} exc {5,6:N2} | render {6,5:N2} gpu {7,5:N2} | fps {8} / {9} | gpuWS {10}' -f $k, $rep, $vals, ($rep - $bRep), $atv, ($atv - $bAtv), $rr, $gg, $fps, $fpsA, $mem
}
