import cv2, numpy as np, sys, json
f,outdir=sys.argv[1],sys.argv[2]
im=cv2.imread(f).astype(np.float32)
bg=np.median(im[:60,:60].reshape(-1,3),0)
dist=np.abs(im-bg).max(2)
d=(dist>28).astype(np.uint8)
d=cv2.morphologyEx(d,cv2.MORPH_OPEN,np.ones((3,3),np.uint8))
cols=d.sum(0)>0; segs=[];ini=None
for x,c in enumerate(cols):
    if c and ini is None: ini=x
    if not c and ini is not None: segs.append((ini,x));ini=None
segs=[s for s in segs if s[1]-s[0]>30]
assert len(segs)==5, segs
nomes=['1-perfil-esq','2-tres-quartos-esq','3-frente','4-tres-quartos-dir','5-perfil-dir']
alvo=np.array([24,21,20],np.float32) # BGR de #141518
S=540; PX,PY=270,490
info={}
for n,(a,b) in zip(nomes,segs):
    ys=np.where(d[:,a:b].any(1))[0]; y0,y1=ys.min(),ys.max()
    cx=(a+b)/2
    # alfa suave: fundo vira #141518 exato; outras cabecas somem (fora das colunas a-8..b+8)
    alfa=np.clip((dist-6)/22,0,1)
    alfa[:,:max(0,a-8)]=0; alfa[:,b+8:]=0
    comp=im*alfa[...,None]+alvo*(1-alfa[...,None])
    M=np.float32([[1,0,PX-cx],[0,1,PY-y1]])
    q=cv2.warpAffine(comp,M,(S,S),flags=cv2.INTER_LANCZOS4,borderMode=cv2.BORDER_CONSTANT,borderValue=alvo.tolist())
    q=np.clip(q,0,255).astype(np.uint8)
    cv2.imwrite(f'{outdir}\\recorte-{n}.png',q)
    big=cv2.resize(q,(1024,1024),interpolation=cv2.INTER_LANCZOS4)
    cv2.imwrite(f'{outdir}\\recorte1024-{n}.png',big)
    info[n]=dict(x=[int(a),int(b)],y=[int(y0),int(y1)],cx=cx,altura=int(y1-y0))
print(json.dumps(info,indent=1))
json.dump(info,open(outdir+'\\recortes.json','w'),indent=1)