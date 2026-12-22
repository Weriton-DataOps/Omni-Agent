# Lê um .glb (malha branca do Hunyuan) e renderiza uma folha de ângulos (yaw e pitch) com sombreamento Lambert e z-buffer.
# Uso: python -I olhar-glb.py <malha.glb> <folha.png>
import json, struct, sys
import numpy as np
from PIL import Image, ImageDraw

arq, saida = sys.argv[1], sys.argv[2]
dados = open(arq, 'rb').read()
_, _, _ = struct.unpack_from('<III', dados, 0)
tam_json = struct.unpack_from('<I', dados, 12)[0]
gltf = json.loads(dados[20:20 + tam_json])
ini_bin = 20 + tam_json + 8
binario = dados[ini_bin:]
TIPOS = {5126: np.float32, 5125: np.uint32, 5123: np.uint16, 5121: np.uint8}
COMPS = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}

def acessor(i):
    a = gltf['accessors'][i]
    bv = gltf['bufferViews'][a['bufferView']]
    off = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    n = a['count'] * COMPS[a['type']]
    return np.frombuffer(binario, TIPOS[a['componentType']], n, off).reshape(a['count'], -1)

prim = gltf['meshes'][0]['primitives'][0]
V = acessor(prim['attributes']['POSITION']).astype(np.float64)
F = acessor(prim['indices']).reshape(-1, 3).astype(np.int64)
V -= (V.max(0) + V.min(0)) / 2
V /= np.abs(V).max()
print(json.dumps({'vertices': len(V), 'faces': len(F), 'nos': len(gltf.get('nodes', []))}))

def rot(yaw, pitch):
    y, p = np.radians(yaw), np.radians(pitch)
    Ry = np.array([[np.cos(y), 0, np.sin(y)], [0, 1, 0], [-np.sin(y), 0, np.cos(y)]])
    Rx = np.array([[1, 0, 0], [0, np.cos(p), -np.sin(p)], [0, np.sin(p), np.cos(p)]])
    return Rx @ Ry

def render(yaw, pitch, L=360):
    P = V @ rot(yaw, pitch).T
    tri = P[F]
    n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-12
    luz = np.array([-0.4, 0.6, 0.7]); luz /= np.linalg.norm(luz)
    tom = np.clip(np.abs(n @ luz), 0, 1) * 0.8 + 0.15
    z = tri[:, :, 2].mean(1)
    ordem = np.argsort(z)
    img = Image.new('RGB', (L, L), (20, 21, 24))
    d = ImageDraw.Draw(img)
    esc = L * 0.45
    for i in ordem:
        pts = [(L / 2 + t[0] * esc, L / 2 - t[1] * esc) for t in tri[i]]
        c = int(tom[i] * 230)
        d.polygon(pts, fill=(c, c, int(c * 1.05) if c < 243 else 255))
    d.text((6, 4), f'yaw {yaw} pitch {pitch}', fill=(120, 200, 255))
    return img

poses = [(0, 0), (45, 0), (90, 0), (135, 0), (180, 0), (-90, 0), (0, 25), (0, -25), (45, 25), (180, 30)]
folha = Image.new('RGB', (360 * 5, 360 * 2))
for k, (y, p) in enumerate(poses):
    folha.paste(render(y, p), ((k % 5) * 360, (k // 5) * 360))
folha.save(saida)
print(saida)
