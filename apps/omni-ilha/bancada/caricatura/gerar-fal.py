# Gera arte do Omni no fal.ai (edit com referência) a partir da arte de referência.
# A chave chega só pela variável FAL_KEY, posta pelo gerar-fal.ps1 a partir do cofre; nunca é impressa.
# Uso: python -I gerar-fal.py <prompt.txt> <saida.png> [endpoint] [referencia.png ...]
import base64, json, os, sys, time, urllib.request

prompt_arq, saida = sys.argv[1], sys.argv[2]
endpoint = sys.argv[3] if len(sys.argv) > 3 else 'fal-ai/flux-2/edit'
refs = sys.argv[4:]
prompt = open(prompt_arq, encoding='utf-8').read().strip()
chave = os.environ.get('FAL_KEY')
if not chave:
    sys.exit('sem FAL_KEY no ambiente')

urls = ['data:image/png;base64,' + base64.b64encode(open(r, 'rb').read()).decode() for r in refs]
campos = {'prompt': prompt, 'image_urls': urls, 'num_images': 1, 'output_format': 'png'}
if 'nano-banana' in endpoint:
    campos['aspect_ratio'] = os.environ.get('FAL_PROPORCAO', '21:9')
    if os.environ.get('FAL_RESOLUCAO'):
        campos['resolution'] = os.environ['FAL_RESOLUCAO']
else:
    campos['image_size'] = {'width': 2048, 'height': 864}

pedido = urllib.request.Request(f'https://fal.run/{endpoint}', data=json.dumps(campos).encode(), method='POST', headers={
    'Authorization': f'Key {chave}', 'Content-Type': 'application/json'})
inicio = time.time()
try:
    with urllib.request.urlopen(pedido, timeout=600) as resp:
        dados = json.load(resp)
except urllib.error.HTTPError as e:
    sys.exit(f'HTTP {e.code}: {e.read().decode("utf-8", "replace")[:600]}')
img = dados['images'][0]
os.makedirs(os.path.dirname(os.path.abspath(saida)), exist_ok=True)
with urllib.request.urlopen(img['url'], timeout=120) as resp:
    open(saida, 'wb').write(resp.read())
print(json.dumps({'saida': saida, 'endpoint': endpoint, 'segundos': round(time.time() - inicio, 1),
                  'largura': img.get('width'), 'altura': img.get('height'), 'semente': dados.get('seed')}))
