# Recorta um retângulo de uma imagem. Uso: python -I recorta.py <entrada> <saida> x0 y0 x1 y1
import sys, cv2
ent, sai, x0, y0, x1, y1 = sys.argv[1], sys.argv[2], *map(int, sys.argv[3:7])
img = cv2.imread(ent, cv2.IMREAD_UNCHANGED)
cv2.imwrite(sai, img[y0:y1, x0:x1])
print(sai, img[y0:y1, x0:x1].shape)
