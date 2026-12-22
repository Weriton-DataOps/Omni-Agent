import sys, cv2, numpy as np
im = cv2.imread(sys.argv[1]); print('tam', im.shape)
g = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)
b = cv2.GaussianBlur(g, (9,9), 2)
c = cv2.HoughCircles(b, cv2.HOUGH_GRADIENT, dp=1.5, minDist=40, param1=80, param2=40, minRadius=60, maxRadius=300)
if c is not None:
    for x in c[0][:12]: print('circ', [round(float(v),1) for v in x])
