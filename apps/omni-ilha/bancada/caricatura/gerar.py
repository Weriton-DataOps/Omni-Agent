# Gera arte do Omni no gpt-image (OpenAI) a partir da arte de referência.
# A chave chega só pela variável OPENAI_API_KEY, posta pelo gerar.ps1 a partir do cofre; nunca é impressa.
# Uso: python -I gerar.py <prompt.txt> <saida.png> [modelo] [tamanho] [referencia.png ...]
import base64, json, os, sys, time, urllib.request, uuid

prompt_arq, saida = sys.argv[1], sys.argv[2]
modelo = sys.argv[3] if len(sys.argv) > 3 else 'gpt-image-2'
tamanho = sys.argv[4] if len(sys.argv) > 4 else '1536x1024'
refs = sys.argv[5:]
prompt = open(prompt_arq, encoding='utf-8').read().strip()
chave = os.environ.get('OPENAI_API_KEY')
if not chave:
    sys.exit('sem OPENAI_API_KEY no ambiente')

campos = {'model': modelo, 'prompt': prompt, 'size': tamanho, 'quality': 'high', 'n': '1'}
fronteira = uuid.uuid4().hex
corpo = bytearray()
for k, v in campos.items():
    corpo += f'--{fronteira}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
for r in refs:
    nome = os.path.basename(r)
    corpo += f'--{fronteira}\r\nContent-Disposition: form-data; name="image[]"; filename="{nome}"\r\nContent-Type: image/png\r\n\r\n'.encode()
    corpo += open(r, 'rb').read() + b'\r\n'
corpo += f'--{fronteira}--\r\n'.encode()

url = 'https://api.openai.com/v1/images/edits' if refs else 'https://api.openai.com/v1/images/generations'
if refs:
    pedido = urllib.request.Request(url, data=bytes(corpo), method='POST', headers={
        'Authorization': f'Bearer {chave}', 'Content-Type': f'multipart/form-data; boundary={fronteira}'})
else:
    pedido = urllib.request.Request(url, data=json.dumps(campos | {'n': 1}).encode(), method='POST', headers={
        'Authorization': f'Bearer {chave}', 'Content-Type': 'application/json'})
inicio = time.time()
try:
    with urllib.request.urlopen(pedido, timeout=600) as resp:
        dados = json.load(resp)
except urllib.error.HTTPError as e:
    sys.exit(f'HTTP {e.code}: {e.read().decode("utf-8", "replace")[:600]}')
os.makedirs(os.path.dirname(os.path.abspath(saida)), exist_ok=True)
open(saida, 'wb').write(base64.b64decode(dados['data'][0]['b64_json']))
uso = dados.get('usage', {})
print(json.dumps({'saida': saida, 'modelo': modelo, 'segundos': round(time.time() - inicio, 1), 'uso': uso}))
