import cv2, numpy as np, sys
c=r'C:\Users\wp.santos\Documents\Omni\apps\omni-ilha\bancada\caricatura\v3\anim\vira\c3d'
b2=cv2.imread(r'C:\Users\wp.santos\Documents\Omni\apps\omni-ilha\bancada\caricatura\v3\anim\b2-quadros.png')[:, :512]
me=cv2.imread(c+'\\prova\\'+sys.argv[1]+'\\p000.png')
me=cv2.resize(me,(512,512))
# silhueta: tudo que difere do fundo
def masc(im): return (np.abs(im.astype(int)-np.array([24,21,20])).sum(2)>30).astype(np.uint8)
a,b=masc(b2),masc(me)
ov=np.zeros((512,512,3),np.uint8); ov[...,2]=a*200; ov[...,1]=b*200
cv2.imwrite(c+'\\prova\\cmp-'+sys.argv[1]+'.png', np.hstack([b2,me,ov]))
print('iou', (a&b).sum()/max(1,(a|b).sum()))
