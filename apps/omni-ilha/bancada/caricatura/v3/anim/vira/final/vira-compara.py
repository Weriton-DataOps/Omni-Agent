# Folha de comparação: vistas direitas originais x espelho das esquerdas (eixo = x do queixo da frente).
# Uso: python vira-compara.py <pasta_final> <saida.png>
import sys, os, json, cv2, numpy as np
FIN, OUT = sys.argv[1], sys.argv[2]
V = os.path.join(FIN, 'vistas')
info = json.load(open(os.path.join(FIN, 'linhas.json'), encoding='utf-8'))['info']
X0 = info['frente']['queixo'][0]
M = np.float32([[-1, 0, 2 * X0], [0, 1, 0]])
def le(k): return cv2.imread(os.path.join(V, k + '.png'))
def esp(k): return cv2.warpAffine(le(k), M, (1024, 1024), borderMode=cv2.BORDER_REPLICATE)
def cel(im, txt):
    c = cv2.resize(im[300:960, 200:860], (330, 330), interpolation=cv2.INTER_AREA)
    cv2.line(c, (int((X0 - 200) / 2), 0), (int((X0 - 200) / 2), 330), (0, 120, 255), 1)
    cv2.putText(c, txt, (6, 18), 0, 0.5, (230, 230, 230), 1, cv2.LINE_AA); return c
l1 = [cel(le('frente'), 'frente'), cel(le('28dir'), '28dir'), cel(le('45dir'), '45dir'), cel(le('65dir'), '65dir')]
l2 = [cel(esp('frente'), 'frente esp'), cel(esp('20esq'), 'esp 20esq'), cel(esp('34esq'), 'esp 34esq'), cel(esp('perfil-esq'), 'esp perfil')]
cv2.imwrite(OUT, np.vstack([np.hstack(l1), np.hstack(l2)]))
