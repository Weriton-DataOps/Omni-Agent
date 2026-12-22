import cv2, numpy as np, sys, json
v=sys.argv[1]; nomes=sys.argv[2:]
alvo=np.array([24,21,20],np.float32)
def norm_bg(im):
    im=im.astype(np.float32); bg=np.median(np.concatenate([im[:40,:40].reshape(-1,3),im[-40:,-40:].reshape(-1,3)]),0)
    dist=np.abs(im-bg).max(2); a=np.clip((dist-6)/22,0,1)
    return im*a[...,None]+alvo*(1-a[...,None]), (dist>28).astype(np.uint8)
def caixa(m):
    m=cv2.morphologyEx(m,cv2.MORPH_OPEN,np.ones((5,5),np.uint8))
    ys,xs=np.where(m>0); return xs.min(),xs.max(),ys.min(),ys.max()
rel={}
for n in nomes:
    T=cv2.imread(f'{v}\\recorte1024-{n}.png'); U=cv2.imread(f'{v}\\up-{n}.png')
    Tn,mT=norm_bg(T); Un,mU=norm_bg(U)
    tx0,tx1,ty0,ty1=caixa(mT); ux0,ux1,uy0,uy1=caixa(mU)
    s=(ty1-ty0)/(uy1-uy0)
    W=np.float32([[s,0,(tx0+tx1)/2-s*(ux0+ux1)/2],[0,s,ty1-s*uy1]])
    k=0.25
    g=lambda im: cv2.GaussianBlur(cv2.cvtColor(cv2.resize(im.astype(np.uint8),None,fx=k,fy=k,interpolation=cv2.INTER_AREA),cv2.COLOR_BGR2GRAY).astype(np.float32),(5,5),0)
    Wk=W.copy(); Wk[:,2]*=k
    # ECC acha o mapa template(T)->input(U); nosso W leva U->T; inverte
    Wi=cv2.invertAffineTransform(Wk).astype(np.float32)
    try:
        cc,Wi=cv2.findTransformECC(g(Tn),g(Un),Wi,cv2.MOTION_AFFINE,(cv2.TERM_CRITERIA_EPS|cv2.TERM_CRITERIA_COUNT,300,1e-6),None,5)
    except cv2.error as e: cc=None
    Wk2=cv2.invertAffineTransform(Wi); 
    sc=float(np.sqrt(abs(np.linalg.det(Wk2[:,:2]))))
    # forca similaridade sem rotacao: mantem o centro do alvo mapeado igual
    c=np.array([512*k,700*k]); src=cv2.invertAffineTransform(Wk2)@np.array([c[0],c[1],1])
    Ws=np.float32([[sc,0,c[0]-sc*src[0]],[0,sc,c[1]-sc*src[1]]]); Ws[:,2]/=k
    F=cv2.warpAffine(Un,Ws,(1024,1024),flags=cv2.INTER_LANCZOS4,borderMode=cv2.BORDER_CONSTANT,borderValue=alvo.tolist())
    F=np.clip(F,0,255).astype(np.uint8)
    cv2.imwrite(f'{v}\\vista-{n}.png',F)
    _,mF=norm_bg(F); fx0,fx1,fy0,fy1=caixa(mF)
    rel[n]=dict(ecc=cc,escala_bbox=round(float(s),4),escala=round(sc,4),alvo=[int(tx0),int(tx1),int(ty0),int(ty1)],final=[int(fx0),int(fx1),int(fy0),int(fy1)])
    print(n,rel[n])
json.dump(rel,open(v+'\\alinhamento.json','w'),indent=1)