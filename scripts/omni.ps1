[CmdletBinding()]
param(
  [ValidateSet('overcore', 'diagnostico', 'estado', 'personalidade', 'atualizar', 'projeto-vscode-abrir', 'contexto', 'experiencia', 'candidatas', 'arquivo', 'manutencao', 'lembrar', 'licao', 'confirmar', 'descartar', 'atualizar-memoria', 'obsoleta', 'consolidar', 'atalhos', 'atalho-vinculo', 'atalho-observar', 'atalho-validar', 'melhorias', 'melhoria-propor', 'melhoria-avaliar', 'melhoria-aprovar', 'melhoria-rejeitar', 'melhoria-promover', 'melhoria-operacional-promover', 'melhoria-operacional-registrar-implementacao', 'falhas', 'falha-registrar', 'falha-analisar', 'falha-evidencias', 'falha-testar', 'falha-avaliar', 'falha-automacao-reivindicar', 'falha-automacao-concluir', 'falha-automacao-bloquear', 'eval-suite', 'eval-historico', 'eval-registrar', 'eval-comparar', 'eval-comportamental', 'eval-personalidade-plano', 'eval-personalidade-historico', 'eval-personalidade-registrar', 'auditoria-sistema', 'checkpoints', 'checkpoint-registrar', 'backlog', 'descoberta-registrar', 'ciclo', 'delegacoes', 'delegacao-preparar', 'delegacao-estado', 'delegacao-leitura-de-volta', 'varredura-dia', 'varreduras', 'repo-configurar', 'repo-status')]
  [string]$Acao = 'estado',
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$Argumentos
)

$ErrorActionPreference = 'Stop'
$raiz = [System.IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$cli = [System.IO.Path]::GetFullPath((Join-Path $raiz 'runtime\cli.mjs'))

if (-not $cli.StartsWith($raiz, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw 'O operador saiu da raiz verificada do plugin.'
}
if (-not (Test-Path -LiteralPath $cli)) {
  throw "Runtime do plugin ausente: $cli"
}

& node --no-warnings $cli $Acao @Argumentos
if ($LASTEXITCODE -ne 0) {
  throw "O operador do Omni falhou com codigo $LASTEXITCODE."
}
