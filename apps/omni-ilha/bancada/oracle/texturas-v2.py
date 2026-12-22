import sys, cv2, numpy as np
b = sys.argv[1]; dst = sys.argv[2]
# Oracle: globo C=(1022,1010) R=742; recorte quadrado x,y em -1.25..1.25 raios -> 512x512 (potência de 2: mipmap no WebGL1)
inte = cv2.imread(b + r'\oracle\oracle-v2.png'); cas = cv2.imread(b + r'\oracle\casco-v2.png')
C = np.array([1022., 1010.]); R = 742.; L = 1.25
def rec(im, x0, y0, x1, y1, W, H):
    A = np.float32([[W/(x1-x0), 0, -x0*W/(x1-x0)], [0, H/(y1-y0), -y0*H/(y1-y0)]])
    return cv2.warpAffine(im, A, (W, H), flags=cv2.INTER_AREA, borderValue=(0,0,0))
box = (C[0]-L*R, C[1]-L*R, C[0]+L*R, C[1]+L*R)
cv2.imwrite(dst + r'\oraculo\oracle-inteiro.png', rec(inte, *box, 512, 512))
cv2.imwrite(dst + r'\oraculo\oracle-casco.png', rec(cas, *box, 512, 512))
m = np.zeros(inte.shape[:2], np.uint8); cv2.circle(m, (1244, 1020), 400, 255, -1)
d = cv2.absdiff(inte, cas).mean(axis=2); print('oracle dif fora da lente', round(float(d[m==0].mean()),2), 'dentro', round(float(d[m>0].mean()),2))
# Overcore: acha a sombra (o maior miolo escuro perto do centro)
oc = cv2.imread(b + r'\overcore\overcore-v2.png'); h, w = oc.shape[:2]; print('overcore', w, h)
g = cv2.GaussianBlur(cv2.cvtColor(oc, cv2.COLOR_BGR2GRAY), (21,21), 6)
esc = (g < 25).astype(np.uint8)
n, lab, st, cen = cv2.connectedComponentsWithStats(esc)
best = None
for i in range(1, n):
    x,y,ww,hh,a = st[i]
    if a > 20000 and abs(cen[i][0]-w/2) < w*0.15 and abs(cen[i][1]-h/2) < h*0.2:
        if best is None or a > st[best][4]: best = i
x,y,ww,hh,a = st[best]; print('sombra bbox', x, y, ww, hh, 'centro', cen[best].round(1))
cx = x + ww/2; cy = y + hh/2
W2 = 2000.; H2 = W2/1.44
box2 = (cx - W2/2, cy - H2/2, cx + W2/2, cy + H2/2); print('recorte oc', [round(v) for v in box2])
cv2.imwrite(dst + r'\nucleo\overcore.png', rec(oc, *box2, 1024, 512))
