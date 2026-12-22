import sys, cv2, numpy as np
o = sys.argv[1]
orig = cv2.imread(o + r'\oracle-original.png'); casco = cv2.imread(o + r'\casco-fal.png')
def circ(im, guess_scale):
    g = cv2.GaussianBlur(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY), (9,9), 2)
    c = cv2.HoughCircles(g, cv2.HOUGH_GRADIENT, dp=1.5, minDist=40, param1=80, param2=40, minRadius=int(150*guess_scale), maxRadius=int(260*guess_scale))
    return c[0][0]
co = np.array([710.2, 438.8, 219.9])
# o casco veio em 1200x896; casa o centro e o raio pelo Hough, conferindo os 3 primeiros
g = cv2.GaussianBlur(cv2.cvtColor(casco, cv2.COLOR_BGR2GRAY), (9,9), 2)
cs = cv2.HoughCircles(g, cv2.HOUGH_GRADIENT, dp=1.5, minDist=40, param1=80, param2=40, minRadius=130, maxRadius=230)[0][:4]
print('casco circ', cs)
cc = cs[0]
s = co[2] / cc[2]
M = np.float32([[s, 0, co[0] - s*cc[0]], [0, s, co[1] - s*cc[1]]])
al = cv2.warpAffine(casco, M, (orig.shape[1], orig.shape[0]))
cv2.imwrite(o + r'\casco-alinhado.png', al)
# recorte em unidades de raio: x -2.25..2.25, y -1.35..2.45
R = co[2]; x0, x1 = co[0]-2.25*R, co[0]+2.25*R; y0, y1 = co[1]-1.35*R, co[1]+2.45*R
W = 640; H = int(round(W*(y1-y0)/(x1-x0)))
def rec(im):
    A = np.float32([[W/(x1-x0), 0, -x0*W/(x1-x0)], [0, H/(y1-y0), -y0*H/(y1-y0)]])
    return cv2.warpAffine(im, A, (W, H), flags=cv2.INTER_AREA)
cv2.imwrite(o + r'\oracle-inteiro.png', rec(orig)); cv2.imwrite(o + r'\oracle-casco.png', rec(al))
print('recorte', W, H)
# prova de alinhamento: diferença fora do globo
m = np.zeros(orig.shape[:2], np.uint8); cv2.circle(m, (int(co[0]), int(co[1])), int(R*1.02), 255, -1)
d = cv2.absdiff(orig, al).mean(axis=2); print('dif media fora', round(float(d[m==0].mean()),2), 'dentro', round(float(d[m>0].mean()),2))
