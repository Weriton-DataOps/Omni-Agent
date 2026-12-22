import sys, cv2
im = cv2.imread(sys.argv[1])
c = im[200:680, 470:950].copy()
for r in (220, 130, 118, 95):
    cv2.circle(c, (240, 239), r, (0,0,255), 1)
cv2.imwrite(sys.argv[2], c)
