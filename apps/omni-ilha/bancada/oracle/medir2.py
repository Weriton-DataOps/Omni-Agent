import sys, cv2, numpy as np
im = cv2.imread(sys.argv[1]); g = cv2.GaussianBlur(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY), (15,15), 4)
for lo, hi in ((550, 800), (180, 380)):
    c = cv2.HoughCircles(g, cv2.HOUGH_GRADIENT, dp=2, minDist=30, param1=60, param2=50, minRadius=lo, maxRadius=hi)
    print(lo, hi, None if c is None else [[round(float(v)) for v in x] for x in c[0][:5]])
# silhueta: tudo que não é preto, sem as órbitas (abre)
m = (cv2.cvtColor(im, cv2.COLOR_BGR2GRAY) > 18).astype(np.uint8)
m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((25,25), np.uint8))
n, lab, st, cen = cv2.connectedComponentsWithStats(m)
i = 1 + np.argmax(st[1:, cv2.CC_STAT_AREA]); x,y,w,h,a = st[i]
print('silhueta', x, y, w, h, 'centro', x+w/2, y+h/2, 'raio eq', (a/np.pi)**.5)
