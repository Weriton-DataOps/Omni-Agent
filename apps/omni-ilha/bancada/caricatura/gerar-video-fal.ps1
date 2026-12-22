# Decifra a chave do fal.ai do cofre e chama o gerar-video-fal.py com ela só no ambiente deste processo. Nunca imprime a chave.
# Uso: gerar-video-fal.ps1 <prompt.txt> <saida.mp4> <endpoint> <inicio.png> [fim.png]
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$arq = Join-Path $env:APPDATA 'omni\access\fal.dpapi'
$bytes = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($arq), $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
$env:FAL_KEY = [Text.Encoding]::UTF8.GetString($bytes).Trim()
[Array]::Clear($bytes, 0, $bytes.Length)
try {
  & 'C:\Program Files\Python311\python.exe' -I (Join-Path $PSScriptRoot 'gerar-video-fal.py') @args
} finally {
  Remove-Item Env:FAL_KEY -ErrorAction SilentlyContinue
}
