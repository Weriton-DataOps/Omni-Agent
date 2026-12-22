import sys, cv2, numpy as np
o = sys.argv[1]
a = cv2.imread(o + r'\oracle-inteiro.png'); b = cv2.imread(o + r'\oracle-casco.png')
cv2.imwrite(o + r'\lado-a-lado.png', np.hstack([a, b]))
