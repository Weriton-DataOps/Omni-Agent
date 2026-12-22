# Prova rápida do C360: renderiza poses paradas e monta a folha prova\ver-<nome>.png ao lado da B2.
# Uso: c360-prova.ps1 <nome> [poses yaw:pitch separados por vírgula]
param([string]$Nome = 'x', [string]$Poses = '0,45,90,135,180,225,270,315,0:25,0:-25,60:20')
$A = $PSScriptRoot
$pasta = Join-Path $A ('prova\' + $Nome)
if (Test-Path $pasta) { Get-ChildItem $pasta -Filter '*.png' | Remove-Item -Confirm:$false }
$ErrorActionPreference = 'Continue'
& "$A\c360-rodar.ps1" poses $pasta 512 $Poses 2 | Select-String -Pattern 'FALHA|poses' | ForEach-Object { $_.Line.Substring(0, [Math]::Min(300, $_.Line.Length)) }
$arqs = $Poses.Split(',') | ForEach-Object {
  $yp = $_.Split(':'); $y = [int]$yp[0]; $p = if ($yp.Count -gt 1) { [int]$yp[1] } else { 0 }
  $n = $(if ($y -lt 0) { 'm' } else { 'p' }) + ('{0:D3}' -f [Math]::Abs($y))
  if ($p -ne 0) { $n += $(if ($p -lt 0) { 'b' } else { 'c' }) + ('{0:D2}' -f [Math]::Abs($p)) }
  $n + '.png'
}
& 'C:\Program Files\Python311\python.exe' -E -P "$A\c360-ver.py" $Nome 384 @arqs
