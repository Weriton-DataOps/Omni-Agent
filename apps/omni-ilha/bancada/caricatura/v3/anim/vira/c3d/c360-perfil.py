# perfil do cabelo em unidades do objeto (X = (u-0.503)/0.142, Y = (0.640-v)/0.142)
# uso: c360-perfil.py <imagem> [rotulo]   -> topo por coluna, extremos por linha, mapa de branco grosseiro
import sys, cv2, numpy as np
im = cv2.imread(sys.argv[1]).astype(int)
H, W = im.shape[:2]
b, g, r = im[..., 0], im[..., 1], im[..., 2]
fundo = im[4, 4]
bri = (b + g + r) / 3
cab = ((b > r + 25) & (b > 90)) | (bri > 165)        # azuis e brancos
bra = cab & (r > 150) & (g > 170)                     # branco / pÃ¡lido
def X(u): return (u / W - 0.503) / 0.142
def Y(v): return (0.640 - v / H) / 0.142
print('topo do cabelo por X (Y):')
lin = []
for xo in np.arange(-2.4, 2.41, 0.2):
    u = int(round((xo * 0.142 + 0.503) * W))
    if 0 <= u < W:
        col = np.where(cab[:, u])[0]
        lin.append('%+.1f:%s' % (xo, ('%.2f' % Y(col.min())) if len(col) else '  -  '))
print('  '.join(lin))
print('largura do cabelo por Y (Xmin..Xmax) e fraÃ§Ã£o branca:')
for yo in np.arange(4.2, -0.21, -0.3):
    v = int(round((0.640 - yo * 0.142) * H))
    if 0 <= v < H:
        row = np.where(cab[v])[0]
        if len(row):
            fb = bra[v].sum() / max(1, cab[v].sum())
            # onde fica o branco nessa linha
            rb = np.where(bra[v])[0]
            wb = ('%.2f..%.2f' % (X(rb.min()), X(rb.max()))) if len(rb) else '-'
            print('  Y %+.1f  X %.2f..%.2f  branco %.2f  (%s)' % (yo, X(row.min()), X(row.max()), fb, wb))
# mapa grosseiro 24x24: '#' branco, '+' azul, '.' resto
print('mapa (# branco, + azul):')
for vy in range(0, H, H // 32):
    s = ''
    for ux in range(0, W, W // 40):
        bl = bra[vy:vy + H // 32, ux:ux + W // 40].mean(); cl = cab[vy:vy + H // 32, ux:ux + W // 40].mean()
        s += '#' if bl > 0.4 else ('+' if cl > 0.4 else '.')
    print('  ' + s)

