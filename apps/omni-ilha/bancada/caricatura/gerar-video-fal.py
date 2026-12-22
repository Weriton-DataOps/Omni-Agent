# Gera vídeo no fal.ai (image-to-video, fila) a partir de um quadro inicial e, opcional, um quadro final.
# A chave chega só pela variável FAL_KEY, posta pelo gerar-video-fal.ps1 a partir do cofre; nunca é impressa.
# Uso: python -I gerar-video-fal.py <prompt.txt> <saida.mp4> <endpoint> <inicio.png> [fim.png]
import base64, json, os, sys, time, urllib.request

prompt_arq, saida, endpoint, inicio_img = sys.argv[1:5]
fim_img = sys.argv[5] if len(sys.argv) > 5 else None
prompt = open(prompt_arq, encoding='utf-8').read().strip()
chave = os.environ.get('FAL_KEY')
if not chave:
    sys.exit('sem FAL_KEY no ambiente')
cab = {'Authorization': f'Key {chave}', 'Content-Type': 'application/json'}

def uri(p):
    return 'data:image/png;base64,' + base64.b64encode(open(p, 'rb').read()).decode()

def pede(url, corpo=None):
    req = urllib.request.Request(url, data=json.dumps(corpo).encode() if corpo is not None else None,
                                 method='POST' if corpo is not None else 'GET', headers=cab)
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            return json.load(resp)
    except urllib.error.HTTPError as e:
        sys.exit(f'HTTP {e.code}: {e.read().decode("utf-8", "replace")[:600]}')

campos = {'prompt': prompt, 'image_url': uri(inicio_img), 'duration': os.environ.get('FAL_DURACAO', '5'),
          'negative_prompt': os.environ.get('FAL_NEGATIVO', 'camera movement, zoom, rotation, morphing, blur')}
if fim_img:
    campos['tail_image_url'] = uri(fim_img)

inicio = time.time()
fila = pede(f'https://queue.fal.run/{endpoint}', campos)
while True:
    time.sleep(8)
    st = pede(fila['status_url'])
    if st.get('status') == 'COMPLETED':
        break
    if time.time() - inicio > 1200:
        sys.exit('fila passou de 20 min')
dados = pede(fila['response_url'])
os.makedirs(os.path.dirname(os.path.abspath(saida)), exist_ok=True)
with urllib.request.urlopen(dados['video']['url'], timeout=300) as resp:
    open(saida, 'wb').write(resp.read())
print(json.dumps({'saida': saida, 'endpoint': endpoint, 'segundos': round(time.time() - inicio, 1)}))
