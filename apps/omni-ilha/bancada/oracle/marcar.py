import sys, cv2
im = cv2.imread(sys.argv[1])
cv2.circle(im, (1022, 1010), 742, (0,0,255), 3)
for r in (350, 318, 60): cv2.circle(im, (1240, 1018), r, (0,255,0), 3)
cv2.imwrite(sys.argv[2], cv2.resize(im, (1024, 1024), interpolation=cv2.INTER_AREA))
