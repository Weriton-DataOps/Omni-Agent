import cv2, numpy as np
oc = cv2.imread(r'C:\Users\wp.santos\Documents\Omni\apps\omni-ilha\bancada\overcore\overcore-v2.png')
x0, y0, x1, y1 = 190, 175, 2190, 175 + 2000/1.44
A = np.float32([[1024/(x1-x0), 0, -x0*1024/(x1-x0)], [0, 512/(y1-y0), -y0*512/(y1-y0)]])
cv2.imwrite(r'C:\Users\wp.santos\Documents\Omni\apps\omni-ilha\nucleo\overcore.png', cv2.warpAffine(oc, A, (1024, 512), flags=cv2.INTER_AREA))
print('v centro', round((892-y0)/(y1-y0),3), 'v disco', round((978-y0)/(y1-y0),3), 'raio sombra em u', round(237/2000,3))
