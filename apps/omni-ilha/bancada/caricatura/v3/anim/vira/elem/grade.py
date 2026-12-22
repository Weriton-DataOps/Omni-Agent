# Sobrepõe uma grade rotulada (a cada 50 px) numa imagem, para medir à mão.  Uso: grade.py <img> <saida> [x0 y0 x1 y1]
import sys
import cv2
im = cv2.imread(sys.argv[1], cv2.IMREAD_COLOR)
if len(sys.argv) > 6:
    x0, y0, x1, y1 = map(int, sys.argv[3:7])
else:
    x0, y0, x1, y1 = 0, 0, im.shape[1], im.shape[0]
im = im.copy()
for x in range(0, im.shape[1], 50):
    c = (0, 0, 255) if x % 100 == 0 else (0, 160, 255)
    cv2.line(im, (x, 0), (x, im.shape[0]), c, 1)
    cv2.putText(im, str(x), (x + 2, y0 + 12), cv2.FONT_HERSHEY_SIMPLEX, 0.35, (0, 255, 255), 1)
for y in range(0, im.shape[0], 50):
    c = (0, 0, 255) if y % 100 == 0 else (0, 160, 255)
    cv2.line(im, (0, y), (im.shape[1], y), c, 1)
    cv2.putText(im, str(y), (x0 + 2, y - 2), cv2.FONT_HERSHEY_SIMPLEX, 0.35, (0, 255, 255), 1)
cv2.imwrite(sys.argv[2], im[y0:y1, x0:x1])
