# Chama qualquer endpoint do fal.ai com campos JSON; valor "@caminho.png" vira data URI. Baixa todo arquivo da resposta.
# A chave chega só pela variável FAL_KEY, posta pelo fal-json.ps1 a partir do cofre; nunca é impressa.
# Uso: python -I fal-json.py <endpoint> <campos.json> <pasta_saida>
import base64, json, mimetypes, os, sys, time, urllib.request

endpoint, campos_arq, pasta = sys.argv[1], sys.argv[2], sys.argv[3]
chave = os.environ.get('FAL_KEY')
if not chave:
    sys.exit('sem FAL_KEY no ambiente')
campos = json.load(open(campos_arq, encoding='utf-8-sig'))
base = os.path.dirname(os.path.abspath(campos_arq))
for k, v in list(campos.items()):
    if isinstance(v, str) and v.startswith('@'):
        arq = os.path.join(base, v[1:])
        tipo = mimetypes.guess_type(arq)[0] or 'image/png'
        campos[k] = f'data:{tipo};base64,' + base64.b64encode(open(arq, 'rb').read()).decode()

pedido = urllib.request.Request(f'https://fal.run/{endpoint}', data=json.dumps(campos).encode(), method='POST', headers={
    'Authorization': f'Key {chave}', 'Content-Type': 'application/json'})
inicio = time.time()
try:
    with urllib.request.urlopen(pedido, timeout=900) as resp:
        dados = json.load(resp)
except urllib.error.HTTPError as e:
    sys.exit(f'HTTP {e.code}: {e.read().decode("utf-8", "replace")[:600]}')
os.makedirs(pasta, exist_ok=True)
baixados = []
def baixar(no, nome):
    if isinstance(no, dict):
        if isinstance(no.get('url'), str) and no['url'].startswith('http'):
            destino = os.path.join(pasta, no.get('file_name') or nome)
            with urllib.request.urlopen(no['url'], timeout=300) as resp:
                open(destino, 'wb').write(resp.read())
            baixados.append(destino)
        for k, v in no.items():
            baixar(v, k)
    elif isinstance(no, list):
        for i, v in enumerate(no):
            baixar(v, f'{nome}-{i}')
baixar(dados, 'saida')
print(json.dumps({'endpoint': endpoint, 'segundos': round(time.time() - inicio, 1), 'arquivos': baixados, 'semente': dados.get('seed')}))
