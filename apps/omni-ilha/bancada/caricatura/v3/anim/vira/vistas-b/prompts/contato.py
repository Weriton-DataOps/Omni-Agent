import cv2, numpy as np, sys
v=sys.argv[1]; ns=['1-perfil-esq','2-tres-quartos-esq','3-frente','4-tres-quartos-dir','5-perfil-dir']
ims=[cv2.resize(cv2.imread(f'{v}\\vista-{n}.png'),(512,512),interpolation=cv2.INTER_AREA) for n in ns]
cv2.imwrite(v+'\\folha-contato.png',np.hstack(ims))