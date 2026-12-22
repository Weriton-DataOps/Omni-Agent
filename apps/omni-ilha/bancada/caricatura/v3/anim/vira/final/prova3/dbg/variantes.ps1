# Gera cópias do vira.html com um termo do shader desligado e renderiza o mesmo instante em cada uma.
param([string]$Ts = '4.53333')
$A = $PSScriptRoot
$F = Split-Path (Split-Path $A)
$Ele = 'C:\Users\wp.santos\Documents\Omni\apps\omni-desktop\node_modules\electron\dist\electron.exe'
$base = [IO.File]::ReadAllText("$F\vira.html")
$V = [ordered]@{
  'a-base'   = @()
  'b-semfum' = @(, @('  em *= uEmite;', '  em *= 0.0;'))
  'c-semcorte' = @(, @('  cab *= smoothstep(lim - 0.03, lim + 0.03, e);', ''))
  'd-semw'   = @(, @('  float w = smoothstep(0.02, 0.85, r0);', '  float w = 0.0;'))
  'e-semest' = @(, @('  cor.rgb += vec3(0.9, 0.95, 1.0) * est * dentro * 0.9;', ''))
  'f-semsmear' = @(, @('  vec2 sm = vec2(uVento.x * 0.45 * troca * w, 0.0);', '  vec2 sm = vec2(0.0);'))
}
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
foreach ($k in $V.Keys) {
  $t = $base
  foreach ($r in $V[$k]) { if (-not $t.Contains($r[0])) { throw ('nao achou em ' + $k) }; $t = $t.Replace($r[0], $r[1]) }
  [IO.File]::WriteAllText("$A\$k.html", $t, (New-Object Text.UTF8Encoding $false))
  & $Ele "$A\dbg.js" "$A\$k.html" "$A\$k" 768 $Ts | Select-Object -Last 1
}
