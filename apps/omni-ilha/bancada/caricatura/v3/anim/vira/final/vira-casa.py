# Mede com qual rosto espelhado cada chave direita casa melhor (IoU da máscara do rosto e bordas por linha).
# Uso: python vira-casa.py <pasta_final>   (lê camadas/ do backup-v2, que tem os rostos originais das direitas)
import sys, os, json, cv2, numpy as np
FIN = sys.argv[1]
CAM = os.path.join(FIN, 'backup-v2', 'camadas')
L = json.load(open(os.path.join(FIN, 'backup-v2', 'linhas.json'), encoding='utf-8'))
X0 = L['info']['frente']['queixo'][0]
M = np.float32([[-1, 0, 2 * X0], [0, 1, 0]])
def masc(k, esp=False):
    a = cv2.imread(os.path.join(CAM, k + '-rosto.png'), cv2.IMREAD_UNCHANGED)[..., 3]
    if esp: a = cv2.warpAffine(a, M, (1024, 1024))
    return a > 127
def bordas(m):
    out = []
    for y in (450, 520, 600, 700, 800):
        xs = np.nonzero(m[y])[0]; out.append((int(xs.min()), int(xs.max())) if len(xs) else None)
    return out
esp = {'e0': masc('frente', True), 'e12': masc('20esq', True), 'e34': masc('34esq', True), 'e90': masc('perfil-esq', True)}
for k in ('28dir', '45dir', '65dir'):
    m = masc(k)
    print(k, 'bordas', bordas(m))
    for n, e in esp.items():
        print('   ', n, 'IoU %.3f' % ((m & e).sum() / (m | e).sum()), 'só dir %d só esp %d' % ((m & ~e).sum(), (e & ~m).sum()))
for n, e in esp.items(): print(n, 'bordas', bordas(e))
# mistura linear entre e34 e e90 (pelas bordas) para achar o ângulo do 65dir
