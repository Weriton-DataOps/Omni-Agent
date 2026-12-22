import cv2, numpy as np, sys
Q, out = sys.argv[1], sys.argv[2]; ids = [int(x) for x in sys.argv[3].split(',')]
t = []
for i in ids:
    im = cv2.imread(Q + '\\%04d.png' % i)[60:700, 134:634]
    im = cv2.resize(im, (250, 320), interpolation=cv2.INTER_AREA)
    cv2.putText(im, str(i), (6, 18), 0, 0.5, (220,220,220), 1, cv2.LINE_AA); t.append(im)
n = (len(t) + 7) // 8
while len(t) < n * 8: t.append(np.zeros_like(t[0]))
cv2.imwrite(out, np.vstack([np.hstack(t[k*8:(k+1)*8]) for k in range(n)]))
