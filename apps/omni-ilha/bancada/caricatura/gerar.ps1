# Decifra a chave OpenAI do cofre e chama o gerar.py com ela só no ambiente deste processo. Nunca imprime a chave.
# Uso: gerar.ps1 <prompt.txt> <saida.png> [modelo] [tamanho] [referencia.png ...]
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$arq = Join-Path $env:APPDATA 'omni\access\openai-realtime.dpapi'
$bytes = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($arq), $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
$env:OPENAI_API_KEY = [Text.Encoding]::UTF8.GetString($bytes).Trim()
[Array]::Clear($bytes, 0, $bytes.Length)
try {
  & 'C:\Program Files\Python311\python.exe' -I (Join-Path $PSScriptRoot 'gerar.py') @args
} finally {
  Remove-Item Env:OPENAI_API_KEY -ErrorAction SilentlyContinue
}
