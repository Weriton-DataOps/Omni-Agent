import sys, os, cv2, numpy as np
A, t, out = sys.argv[1], sys.argv[2], sys.argv[3]
y0, y1, x0, x1 = [int(v) for v in (sys.argv[4] if len(sys.argv) > 4 else '200,500,150,450').split(',')]
c = []
for k in sorted(d for d in os.listdir(A) if os.path.isdir(os.path.join(A, d))):
    f = os.path.join(A, k, 't%s.png' % t)
    if not os.path.exists(f): continue
    im = cv2.imread(f)[y0:y1, x0:x1].copy(); cv2.putText(im, k, (5, 18), 0, 0.55, (255, 255, 255), 1); c.append(im)
cv2.imwrite(out, np.hstack(c))
