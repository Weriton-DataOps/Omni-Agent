# Rig 2.5D do Omni r2 (yaw + pitch; técnica B): UM desenho (b2-arte) separado em camadas com profundidade. Nada de arte nova.
# Entra: b2-cabelo.png, b2-rosto.png, b2-aux.png (separação do B2, mesma pasta)
# Sai:
#   rig2-face.png     RGBA  crânio base: obsidiana + aro, SEM sigilo e SEM os reflexos (viram camadas próprias)
#   rig2-orelhas.png  RGBA  orelha esq e dir (o shader separa pelo lado)
#   rig2-cabelo.png   RGBA  cabelo inteiro; atrás das orelhas e embaixo do crânio completado (inpaint) para não abrir vão
#   rig2-prof.png     RGB   R = cola (1 = franja presa na testa: usa a mesma malha do crânio)
#                          G,B = profundidade das outras camadas de cabelo em 16 bits (alto, baixo; (z + 0.25) / 0.5)
#   rig2-brilho.png   cinza brilho/reflexo do rosto (luminância extra, camada própria, presa à luz do mundo)
#   rig2-perfil.json  centro e meia-largura do crânio por linha (secção do elipsoide)
#   rig2-camadas-prova.png  mapa das camadas com as cores de cada uma
# Uso: python rig2-camadas.py   (RIG2_APERTO=0.xx aperta o cabelo da direita) <pasta>
import sys, os, json
import cv2
import numpy as np

p = sys.argv[1]
ros = cv2.imread(os.path.join(p, 'b2-rosto.png'), cv2.IMREAD_UNCHANGED).astype(np.float32)   # BGRA alfa reto
aux = cv2.imread(os.path.join(p, 'b2-aux.png'), cv2.IMREAD_COLOR).astype(np.float32) / 255.0   # B=sigilo G=emissor R=raiz
cab = cv2.imread(os.path.join(p, 'b2-cabelo.png'), cv2.IMREAD_UNCHANGED).astype(np.float32)
H, W = ros.shape[:2]
alfa = ros[..., 3] / 255.0
m = alfa > 0.5
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)

# ---------- 1. contorno do crânio por linha (nas linhas das orelhas, ajuste cúbico das vizinhas limpas) ----------
E0, E1 = 560, 726
L = np.full(H, np.nan); R = np.full(H, np.nan)
for y in range(H):
    xs = np.nonzero(m[y])[0]
    if len(xs): L[y], R[y] = xs.min(), xs.max() + 1
limpas = np.r_[470:E0, E1:820]
for borda in (L, R):
    c = np.polyfit(limpas, borda[limpas], 3)
    borda[E0:E1] = np.polyval(c, np.arange(E0, E1))

fora = np.zeros((H, W), np.float32)
for y in range(E0 - 4, E1 + 4):
    if np.isnan(L[y]): continue
    fora[y] = np.clip((L[y] - xx[0]) / 2.0 + 0.5, 0, 1) + np.clip((xx[0] - R[y]) / 2.0 + 0.5, 0, 1)
fora = np.clip(fora, 0, 1)
a_ore = alfa * fora
a_face = alfa * (1 - fora)

# ---------- 2. tira o sigilo pintado (vira camada desenhada na superfície) ----------
sig = aux[..., 0]
reg = cv2.dilate((sig > 0.02).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (75, 75))) > 0
bgr = ros[..., :3].clip(0, 255).astype(np.uint8)
escuro = np.median(bgr[(alfa > 0.95) & ~reg & (yy < 760)], axis=0)
fonte = np.where((alfa < 0.95)[..., None], escuro, bgr).astype(np.uint8)
lisa = cv2.inpaint(fonte, reg.astype(np.uint8) * 255, 15, cv2.INPAINT_TELEA)
suave = np.clip(cv2.GaussianBlur(reg.astype(np.float32), (0, 0), 8) * 1.4, 0, 1)[..., None]
cor_face = bgr.astype(np.float32) * (1 - suave) + lisa.astype(np.float32) * suave

# ---------- 3. brilho: reflexo vítreo (cinza claro, pouco saturado) sai do crânio e vira camada própria ----------
B_, G_, R_ = cor_face[..., 0], cor_face[..., 1], cor_face[..., 2]
lum = 0.114 * B_ + 0.587 * G_ + 0.299 * R_
miolo = cv2.erode((a_face > 0.9).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13))) > 0
cinza = (B_ - R_) < 45                       # o aro é azul saturado: fica no crânio
base_loc = cv2.GaussianBlur(cv2.erode(lum, np.ones((41, 41), np.uint8)), (0, 0), 12)  # nível escuro local
exc = np.clip(lum - np.maximum(base_loc, 20) - 8, 0, None) * miolo * cinza * (yy < 800)
exc = cv2.GaussianBlur(exc, (0, 0), 1.0)
mreflexo = cv2.dilate((exc > 2).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
# crânio sem o reflexo: inpaint só onde havia reflexo
semref = cv2.inpaint(cor_face.clip(0, 255).astype(np.uint8), mreflexo.astype(np.uint8) * 255, 9, cv2.INPAINT_TELEA).astype(np.float32)
transi = np.clip(cv2.GaussianBlur(mreflexo.astype(np.float32), (0, 0), 2.0) * 1.5, 0, 1)[..., None]
base_face = cor_face * (1 - transi) + semref * transi
lum_base = 0.114 * base_face[..., 0] + 0.587 * base_face[..., 1] + 0.299 * base_face[..., 2]
brilho = np.clip(lum - lum_base, 0, 255) * (a_face > 0.5)
# cor média do reflexo (o shader pinta a luminância com ela)
sel = brilho > 25
cor_ref = (cor_face[sel] - base_face[sel]).mean(axis=0)
cor_ref = cor_ref / max(cor_ref.max(), 1e-3)
print('reflexo px', int(sel.sum()), 'cor (bgr norm)', np.round(cor_ref, 3), 'max', float(brilho.max()))

def salva(nome, cor, a):
    cv2.imwrite(os.path.join(p, nome), np.dstack([cor, a[..., None] * 255]).clip(0, 255).astype(np.uint8))

# ---------- 3b. ARO: sai da pintura e vira perfil preso à SILHUETA (largura constante na tela, nunca estica) ----------
# perfil por linha: cor do aro em função da distância (px) à borda do contorno do crânio, lado esq e dir.
# a base do crânio perde essa faixa (inpaint escuro): esticada no lado de perto, a obsidiana lisa não faz listras.
DA, D1, D2 = 64, 28, 42          # colunas do perfil; aro inteiro até D1, some até D2
Lc = L.copy(); Rc = R.copy()
for y in range(H):                # mesmas bordas que o shader usa (perfil preso entre 470 e 912)
    yc = min(max(y, 470), 912)
    Lc[y], Rc[y] = L[yc], R[yc]
dd = np.arange(DA, dtype=np.float32)
m_aro = 1 - np.clip((dd - D1) / (D2 - D1), 0, 1) ** 2 * (3 - 2 * np.clip((dd - D1) / (D2 - D1), 0, 1))
aro = np.zeros((H, 2 * DA, 4), np.float32)
for y in range(H):
    for lado, (x0, sgn) in enumerate(((Lc[y], 1), (Rc[y] - 1, -1))):
        xs_ = np.clip(np.round(x0 + sgn * dd).astype(int), 0, W - 1)
        aro[y, lado * DA:(lado + 1) * DA, :3] = base_face[y, xs_]
        aro[y, lado * DA:(lado + 1) * DA, 3] = a_face[y, xs_] * m_aro
# nas linhas das orelhas a pintura tem resto de orelha colado no aro: interpola entre as linhas limpas vizinhas
for y in range(E0, E1):
    f = (y - (E0 - 1)) / (E1 - (E0 - 1))
    aro[y] = aro[E0 - 1] * (1 - f) + aro[E1] * f
cv2.imwrite(os.path.join(p, 'rig2-aro.png'), np.dstack([aro[..., :3], aro[..., 3:] * 255]).clip(0, 255).astype(np.uint8))
# base: faixa da borda (até D2 + 4 px do contorno) refeita escura por inpaint
dist_borda = np.minimum(xx - Lc[:, None], (Rc[:, None] - 1) - xx)
faixa = (dist_borda < D2 + 4) & (a_face > 0.01)
faixa_u8 = cv2.dilate(faixa.astype(np.uint8), np.ones((3, 3), np.uint8))
# preenchimento por convolução normalizada (média borrada só do miolo válido): liso nas duas direções. O inpaint TELEA
# deixava riscos horizontais que, esticados no lado de perto, viravam listras.
valido = ((a_face > 0.9) & ~(faixa_u8 > 0)).astype(np.float32)
lisa_b = np.zeros_like(base_face)
peso = np.zeros((H, W), np.float32)
for sg_, wt in ((10, 1.0), (24, 0.25), (60, 0.05)):
    lisa_b += cv2.GaussianBlur(base_face * valido[..., None], (0, 0), sg_) * wt
    peso += cv2.GaussianBlur(valido, (0, 0), sg_) * wt
lisa_b = np.where(peso[..., None] > 1e-4, lisa_b / np.maximum(peso, 1e-4)[..., None], escuro)
tr_b = np.clip(cv2.GaussianBlur(faixa.astype(np.float32), (0, 0), 3) * 1.3, 0, 1)[..., None]
base_face = base_face * (1 - tr_b) + lisa_b * tr_b

# ---------- 3c. (r2) o V pintado no meio do rosto: no giro o braço que encolhe vira um "vinco" duro ----------
# amacia só a BORDA do V (onde a luminância muda), mais forte no braço direito; o desenho do V continua lá de frente.
lum_b = 0.114 * base_face[..., 0] + 0.587 * base_face[..., 1] + 0.299 * base_face[..., 2]
lum_s = cv2.GaussianBlur(lum_b.astype(np.float32), (0, 0), 3)
gm = np.hypot(cv2.Sobel(lum_s, cv2.CV_32F, 1, 0, ksize=3), cv2.Sobel(lum_s, cv2.CV_32F, 0, 1, ksize=3))
interior = cv2.erode((a_face > 0.95).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (31, 31))) > 0
borda_v = np.clip(gm / max(np.percentile(gm[interior], 97), 1e-3), 0, 1) * interior
borda_v = np.clip(cv2.GaussianBlur(borda_v.astype(np.float32), (0, 0), 9) * 2.2, 0, 1)
cx_f = float((L[600] + R[600]) / 2); hw_f = float((R[600] - L[600]) / 2)
sst = lambda a, b, x: np.clip((x - a) / (b - a), 0, 1) ** 2 * (3 - 2 * np.clip((x - a) / (b - a), 0, 1))
lado_v = 0.40 + 0.60 * sst(cx_f - 0.25 * hw_f, cx_f + 0.35 * hw_f, xx)
zona_v = sst(0.50, 0.56, yy / H) * (1 - sst(0.80, 0.86, yy / H))
w_v = (borda_v * lado_v * zona_v * 0.90)[..., None]
val_v = interior.astype(np.float32)
suave_v = cv2.GaussianBlur((base_face * val_v[..., None]).astype(np.float32), (0, 0), 16) / np.maximum(cv2.GaussianBlur(val_v, (0, 0), 16), 1e-4)[..., None]
antes_v = gm[interior & (zona_v > 0.5) & (xx > cx_f)].mean()
base_face = base_face * (1 - w_v) + suave_v * w_v
lum_d = cv2.GaussianBlur((0.114 * base_face[..., 0] + 0.587 * base_face[..., 1] + 0.299 * base_face[..., 2]).astype(np.float32), (0, 0), 3)
gm_d = np.hypot(cv2.Sobel(lum_d, cv2.CV_32F, 1, 0, ksize=3), cv2.Sobel(lum_d, cv2.CV_32F, 0, 1, ksize=3))
print('vinco V (gradiente medio, lado direito): antes %.2f depois %.2f' % (antes_v, gm_d[interior & (zona_v > 0.5) & (xx > cx_f)].mean()))

salva('rig2-face.png', base_face, a_face)
salva('rig2-orelhas.png', ros[..., :3], a_ore)

# ---------- 4. cabelo: completa o que a orelha escondia (a de trás recolhe e mostraria buraco) ----------
ore_d = cv2.dilate((a_ore > 0.02).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))) > 0
a_cab = cab[..., 3] / 255.0
cab_ok = (a_cab > 0.9) & ~ore_d
# alfa: fecha a massa do cabelo por cima da orelha (só até onde o cabelo já descia ao lado), nunca abaixo de y=625
fechado = cv2.morphologyEx(((a_cab > 0.5) & ~ore_d).astype(np.uint8), cv2.MORPH_CLOSE,
                           cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (41, 41))) > 0
fechado2 = cv2.morphologyEx(((a_cab > 0.5) & ~ore_d).astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (91, 91))) > 0
novo = ore_d & (fechado | fechado2) & (yy < 600)
cor_c = cab[..., :3].clip(0, 255).astype(np.uint8)
pint = cv2.inpaint(cor_c, (~cab_ok).astype(np.uint8) * 255, 11, cv2.INPAINT_TELEA).astype(np.float32)
a_novo = np.where(ore_d, novo.astype(np.float32), a_cab)
a_novo = np.where(ore_d, cv2.GaussianBlur(a_novo, (0, 0), 1.5), a_novo)
cor_n = np.where(ore_d[..., None], pint, cab[..., :3])
# (r2) o lado direito do cabelo sai mais cheio que o esquerdo no giro: aperta só a massa de fora (longe da franja e da
# testa) na horizontal. APERTO = quanto a distância além de x0 encolhe (0,10 = 10%). Medido no render pelo alfa do cabelo.
APERTO = float(os.environ.get('RIG2_APERTO', '0.0'))
if APERTO > 0:
    cxa = float((L[600] + R[600]) / 2); hwa = float((R[600] - L[600]) / 2)
    x0a = cxa + 0.45 * hwa
    dd_ = np.maximum(xx - x0a, 0)
    rampa = dd_ * dd_ / (dd_ + 0.35 * hwa)          # entra macio (derivada 0 em x0) e vira linear
    mapx = (xx + APERTO * rampa).astype(np.float32)
    mapy = yy.astype(np.float32)
    pm_c = cv2.remap(cor_n.astype(np.float32) * a_novo[..., None], mapx, mapy, cv2.INTER_LINEAR, borderValue=0)
    a_ap = cv2.remap(a_novo.astype(np.float32), mapx, mapy, cv2.INTER_LINEAR, borderValue=0)
    cor_n = np.where(a_ap[..., None] > 1e-3, pm_c / np.maximum(a_ap, 1e-3)[..., None], cor_n)
    print('aperto direito %.3f: area dir %.0f -> %.0f' % (APERTO, (a_novo * (xx >= cxa)).sum(), (a_ap * (xx >= cxa)).sum()))
    a_novo = a_ap
    # o auxiliar (raiz/emissor/sigilo) tem que acompanhar o cabelo apertado
    aux_ap = cv2.remap(aux.astype(np.float32), mapx, mapy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    sig_keep = aux[..., 0:1]
    aux = np.concatenate([sig_keep, aux_ap[..., 1:3]], axis=-1)
    cv2.imwrite(os.path.join(p, 'rig2-aux.png'), (aux * 255).clip(0, 255).round().astype(np.uint8))
else:
    cv2.imwrite(os.path.join(p, 'rig2-aux.png'), (aux * 255).clip(0, 255).round().astype(np.uint8))
cv2.imwrite(os.path.join(p, 'rig2-cabelo.png'), np.dstack([cor_n, a_novo * 255]).clip(0, 255).astype(np.uint8))

# ---------- 5. perfil do crânio (secção elíptica por linha); acima da linha 470 o crânio continua sob o cabelo ----------
Y0, Y1, N = 0.36, 0.94, 96
perf = []
for i in range(N):
    y = int(round((Y0 + (Y1 - Y0) * i / (N - 1)) * H))
    y = min(max(y, 470), 912)
    perf.append([round(float((L[y] + R[y]) / 2 / W), 5), round(float((R[y] - L[y]) / 2 / W), 5)])
# profundidade (meio-eixo z) por linha: se seguisse a largura de cada linha, a testa (mais estreita) andaria menos que as
# bochechas e o traço do sigilo inclinaria no giro ("cabeça tombando"). Fica igual à da linha mais larga em cima e só
# afina no queixo, devagar: a linha do meio do rosto anda inteira, na vertical.
hws = np.array([q[1] for q in perf])
imax = int(np.argmax(hws))
HWM = float(hws[imax])
for i in range(N):
    hd = HWM if i <= imax else 0.45 * hws[i] + 0.55 * HWM
    perf[i].append(round(float(hd * 1.12), 5))
json.dump({'y0': Y0, 'y1': Y1, 'n': N, 'cxhw': perf, 'corReflexo': [float(cor_ref[2]), float(cor_ref[1]), float(cor_ref[0])]},
          open(os.path.join(p, 'rig2-perfil.json'), 'w'))
print('perfil: hw max %.4f na linha %.3f; hd topo %.4f queixo %.4f' % (HWM, Y0 + (Y1 - Y0) * imax / (N - 1), perf[0][2], perf[-1][2]))

# ---------- 6. camadas de cabelo por profundidade (uma malha só, costuras suaves: nunca rasga) ----------
cx = perf[int((0.46 - Y0) / (Y1 - Y0) * (N - 1))][0] * W
hw = perf[int((0.46 - Y0) / (Y1 - Y0) * (N - 1))][1] * W
raiz = aux[..., 2]                                  # 0 no couro, 1 nas pontas
dx = np.abs(xx - cx) / hw
sstep = lambda a, b, x: np.clip((x - a) / (b - a), 0, 1) ** 2 * (3 - 2 * np.clip((x - a) / (b - a), 0, 1))
# franja: perto da linha do cabelo, em cima do crânio -> cola na testa
# a raiz cola 100% na testa e a cola cai devagar até as pontas (sem degrau de profundidade = sem dobra no giro)
cola = (1 - sstep(0.0, 0.55, raiz)) * (1 - sstep(0.80, 1.15, dx)) * (1 - sstep(0.47, 0.53, yy / H))
# topo/crista: frente do volume do cabelo, anda com o rosto mas menos
z_topo = 0.14 * np.exp(-(dx / 1.05) ** 2) * (1 - sstep(0.10, 0.90, raiz))
# laterais: nas têmporas, um tico à frente do plano do contorno -> no lado que se afasta continuam fora da
# silhueta (o cabelo não "some" atrás do crânio); no lado de perto só encolhem
z_lat = 0.030 * sstep(0.85, 1.40, dx)
# trás: só a massa de cima/central (pontas que sobem) fica atrás do crânio -> anda ao contrário do rosto (paralaxe)
z_tras = -0.075 * sstep(0.30, 0.95, raiz) * (1 - sstep(0.90, 1.45, dx))
z = z_topo + z_lat + z_tras
z = cv2.GaussianBlur(z.astype(np.float32), (0, 0), 26)
cola = cv2.GaussianBlur(cola.astype(np.float32), (0, 0), 10)
cola = np.round(cola * 255) / 255                    # o shader vê a cola em 8 bits: mede com ela
cola_z = cola.copy()                                 # (r3) cola "fina" para a profundidade 3D da franja
# profundidade final como o shader calcula: franja = superfície do crânio (mesma fórmula do zCabelo)
ysn = (np.arange(H) + 0.5) / H
pa = np.array(perf)
fi = np.clip((ysn - Y0) / (Y1 - Y0), 0, 1) * (N - 1)
i0 = np.floor(fi).astype(int); i1 = np.minimum(i0 + 1, N - 1); fr = fi - i0
pcx = pa[i0, 0] * (1 - fr) + pa[i1, 0] * fr; phw = pa[i0, 1] * (1 - fr) + pa[i1, 1] * fr
phd = pa[i0, 2] * (1 - fr) + pa[i1, 2] * fr
rr = ((xx[0] + 0.5) / W - pcx[:, None]) / phw[:, None]
zcr = np.where(np.abs(rr) < 0.6, np.sqrt(np.clip(1 - rr * rr, 0, 1)), np.maximum(0, 0.8 - 0.75 * (np.abs(rr) - 0.6)))   # tangente em r=0,6: sempre >= crânio
zfinal = z * (1 - cola) + zcr * phd[:, None] * cola
# limite de inclinação |dz/dx| <= K por linha (envelope de Lipschitz por baixo: só ADIANTA o cabelo, nunca o põe atrás do
# crânio -> nunca abre vão). Média de funções K-Lipschitz continua K-Lipschitz, então o desfoque depois não estraga.
K = 0.95
passo_k = K / W
env = zfinal.astype(np.float64).copy()
for i in range(1, W):
    env[:, i] = np.maximum(env[:, i], env[:, i - 1] - passo_k)
for i in range(W - 2, -1, -1):
    env[:, i] = np.maximum(env[:, i], env[:, i + 1] - passo_k)
print('envelope: subiu no máximo %.4f, na franja (cola>0.95) %.4f' % ((env - zfinal).max(), (env - zfinal)[cola > 0.95].max()))
zfinal = cv2.GaussianBlur(env.astype(np.float32), (0, 0), 2)
dz = np.gradient(zfinal, axis=1) * W
zona = cv2.dilate((a_novo > 0.05).astype(np.uint8), np.ones((31, 31), np.uint8)) > 0
MANTEM = 0.80    # = MANTEM no shader: o cabelo (fora da franja) quase não encolhe na horizontal (volume, não cartão)
# peso da cola só para a largura: bem mais suave que a cola (transição larga = sem dobra), 8 bits como o shader vê
cola_l = np.clip(cv2.GaussianBlur(cola.astype(np.float32), (0, 0), 34) * 1.25, 0, 1)
cola8 = np.round(cola_l * 255) / 255
dcola = np.gradient(cv2.GaussianBlur(cola8.astype(np.float32), (0, 0), 1), axis=1) * W
xrel = (xx + 0.5) / W - pcx[:, None]
for g in (32, 38):
    s_, c_ = np.sin(np.radians(g)), np.cos(np.radians(g))
    ce = c_ + MANTEM * (1 - c_) * (1 - cola8)
    pior = None
    for sg in (1, -1):
        d = (ce - xrel * MANTEM * (1 - c_) * dcola + sg * s_ * dz)[zona]
        pior = d if pior is None else np.minimum(pior, d)
    print('a %d graus: dx_tela/dx_arte min %.3f p1 %.3f (abaixo de 0 dobra)' % (g, pior.min(), np.percentile(pior, 1)))
cola = cola_l
dzl = np.abs(np.gradient(z, axis=1) * W)
ruim = zona & (np.abs(dz) > 1.0)
print('inclinacao: so camadas max %.3f | final max %.3f | pontos >1.0: %d, cola media neles %.2f, y %s x %s' % (
    dzl[zona].max(), np.abs(dz[zona]).max(), ruim.sum(), cola[ruim].mean() if ruim.any() else 0,
    np.percentile(yy[ruim], [5, 50, 95]).round() if ruim.any() else '-', np.percentile(xx[ruim], [5, 50, 95]).round() if ruim.any() else '-'))
print('profundidade min/max', float(z.min()), float(z.max()))
# 16 bits: G = alto, B = baixo (filtro bilinear é linear: alto*256+baixo interpola certo; sem mipmap no shader)
z16 = np.round(np.clip((zfinal + 0.25) / 0.5, 0, 1) * 65535).astype(np.int64)   # profundidade FINAL (franja já no crânio)
prof = np.dstack([z16 & 255, z16 >> 8, np.round(cola * 255)])   # BGR em disco: B=z baixo G=z alto R=cola
cv2.imwrite(os.path.join(p, 'rig2-prof.png'), prof.clip(0, 255).astype(np.uint8))
cv2.imwrite(os.path.join(p, 'rig2-brilho.png'), brilho.clip(0, 255).astype(np.uint8))

# ---------- 7. prova: cada camada com uma cor ----------
pv = np.zeros((H, W, 3), np.float32)
ac = a_novo[..., None]
camadas_cab = {
    'tras': (z < -0.045), 'lateral_esq': (z >= -0.045) & (z < 0.03) & (xx < cx), 'lateral_dir': (z >= -0.045) & (z < 0.03) & (xx >= cx),
    'topo': (z >= 0.03) & (cola < 0.5), 'franja': (cola >= 0.5)}
cores = {'tras': (140, 40, 40), 'lateral_esq': (40, 140, 220), 'lateral_dir': (220, 140, 40), 'topo': (60, 200, 60), 'franja': (230, 60, 230)}
for k, msk in camadas_cab.items():
    pv += np.where(msk[..., None], np.array(cores[k], np.float32) * ac, 0)
pv = pv * (1 - a_face[..., None]) + a_face[..., None] * 50
pv = np.where((a_ore > 0.5)[..., None] & (xx < cx)[..., None], (0, 90, 255), pv)
pv = np.where((a_ore > 0.5)[..., None] & (xx >= cx)[..., None], (255, 90, 0), pv)
pv = np.maximum(pv, brilho[..., None] * 2.5)
pv = np.maximum(pv, (sig[..., None] * np.array([255, 255, 0])))
cv2.imwrite(os.path.join(p, 'rig2-camadas-prova.png'), pv.clip(0, 255).astype(np.uint8))
print('ok', {k: int(v.sum()) for k, v in camadas_cab.items()})


# ---------- 8. (r3) VOLUME 3D: a cabeça vira modelo de verdade (gira 360 e acena), o shader faz ray-march ----------
# Saem:
#   rig2-vol.png          RGB  R = distância assinada ao contorno do cabelo CHEIO (buraco do rosto fechado até a nuca)
#                              G = distância assinada ao contorno do cabelo ORIGINAL (a arte)
#                              (128 + 3 * px da arte de 1024, + dentro), B = zf: profundidade da frente do cabelo (8 bits)
#   rig2-cabelo-cheio.png RGB  cor do cabelo definida em TODO lugar: dentro da arte = arte; buraco do rosto = espelho do
#                              cabelo de cima (vira a nuca vista de costas); fora = preenchimento suave
#   rig2-perfil.json      + 'cab3' por linha (RX, zm, RZ) da elipse que limita a profundidade do cabelo; corObs
sst3 = lambda a, b, x: np.clip((x - a) / (b - a), 0, 1) ** 2 * (3 - 2 * np.clip((x - a) / (b - a), 0, 1))
ysn = (np.arange(H) + 0.5) / H
xsn = (np.arange(W) + 0.5) / W
# crânio 3D: MESMAS fórmulas do shader (cúpula em cima, queixo que afina devagar)
SK0, SK1, DOMO_Y, DOMO_R = 0.22, 0.94, 0.40, 0.18
dome = np.where(ysn < DOMO_Y, np.sqrt(np.clip(1 - ((DOMO_Y - ysn) / DOMO_R) ** 2, 0, 1)), 1.0)
taper = 1 - 0.55 * sst3(0.76, 0.945, ysn)
zc_y = 0.03 * sst3(0.52, 0.92, ysn)
hwD = phw * dome
hdT = phd * dome * taper
rr3 = (xsn[None, :] - pcx[:, None]) / np.maximum(hwD[:, None], 1e-4)
linha_ok = ((ysn > SK0) & (ysn < SK1))[:, None]
dentro_cr = linha_ok & (np.abs(rr3) < 1)
zsk = zc_y[:, None] + hdT[:, None] * np.sqrt(np.clip(1 - rr3 ** 2, 0, 1))
zsk = np.where(linha_ok, zsk, zc_y[:, None])
# frente do cabelo: franja colada = superfície do crânio; resto = camadas antigas
zf3 = z * (1 - cola_z) + zsk * cola_z
# (a) por cima do crânio sem rosto, o cabelo nunca fica mais de 6 centésimos atrás da casca (de frente ele aparece igual)
zf3 = np.where(dentro_cr, np.maximum(zf3, zsk - 0.06), zf3)
# (b) onde a arte tem rosto, o cabelo fica atrás da casca: de frente o rosto cobre o cabelo, como na pintura
wface = np.clip(cv2.GaussianBlur(a_face.astype(np.float32), (0, 0), 3) * 1.6, 0, 1) * dentro_cr
zf3 = zf3 * (1 - wface) + np.minimum(zf3, zsk + 0.004) * wface
zf3 = cv2.GaussianBlur(zf3.astype(np.float32), (0, 0), 1.5)
a_o = a_novo.astype(np.float32)
# buraco do rosto: espelha o cabelo de cima para baixo a partir de onde o cabelo acaba sob o rosto (nuca vista de costas)
cols = np.nonzero((a_face > 0.5).any(axis=0))[0]
ytop = np.full(W, np.nan)
for x in cols:
    rows = np.nonzero(a_face[:, x] > 0.5)[0]
    r0_ = rows.min()
    abaixo = np.nonzero(a_o[r0_:, x] < 0.5)[0]
    if len(abaixo):
        ytop[x] = r0_ + abaixo[0]
ok = ~np.isnan(ytop)
xi = np.arange(W)
ytop_f = np.interp(xi, xi[ok], ytop[ok])
ytop_f = cv2.GaussianBlur(ytop_f.reshape(1, -1).astype(np.float32), (0, 0), 6).ravel()
KESP = 1.6
YNUCA = 0.672 * H
src_y = ytop_f[None, :] - (yy - ytop_f[None, :]) * KESP
mapx_m = np.ascontiguousarray(np.broadcast_to(xx, (H, W))).astype(np.float32)
mapy_m = src_y.astype(np.float32)
a_m = cv2.remap(a_o, mapx_m, mapy_m, cv2.INTER_LINEAR, borderValue=0)
c_m = cv2.remap((cor_n * a_o[..., None]).astype(np.float32), mapx_m, mapy_m, cv2.INTER_LINEAR, borderValue=0)
c_m = np.where(a_m[..., None] > 1e-3, c_m / np.maximum(a_m, 1e-3)[..., None], 0)
# só por dentro da silhueta do crânio (de frente fica escondido atrás do rosto; nunca aparece ao lado dele)
dentro_m = cv2.erode(dentro_cr.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(np.float32)
ynuca_x = YNUCA - 0.05 * H * np.clip((xx - 0.505 * W) / (0.20 * W), -1.4, 1.4) ** 2   # linha da nuca em arco (sobe nas laterais)
zona_m = (yy > ytop_f[None, :]) * dentro_m * (1 - sst3(ynuca_x - 14, ynuca_x + 6, yy))
a_m = a_m * zona_m
a_f = np.maximum(a_o, a_m)
cor_f = np.where((a_o > 0.5)[..., None], cor_n, np.where((a_m > 0.02)[..., None], c_m, cor_n))
# fora do alfa: preenchimento suave (convolução normalizada) só a partir do que é cabelo de verdade
val = (a_f > 0.5).astype(np.float32)
acc = np.zeros_like(cor_f); wsum = np.zeros((H, W), np.float32)
for sg_, wt in ((3, 1.0), (10, 0.3), (30, 0.08), (90, 0.02)):
    acc += cv2.GaussianBlur((cor_f * val[..., None]).astype(np.float32), (0, 0), sg_) * wt
    wsum += cv2.GaussianBlur(val, (0, 0), sg_) * wt
fill = acc / np.maximum(wsum, 1e-5)[..., None]
cor_f = np.where((a_f > 0.5)[..., None], cor_f, fill)
tr = np.clip((a_f - 0.02) / 0.48, 0, 1)[..., None]
cor_f = cor_f * tr + fill * (1 - tr)
cv2.imwrite(os.path.join(p, 'rig2-cabelo-cheio.png'), cor_f.clip(0, 255).astype(np.uint8))


def sdf(alfa_):
    """distância assinada (px da arte) ao contorno alfa = 0,5, subpixel pelo próprio alfa na borda"""
    dentro = (alfa_ > 0.5).astype(np.uint8)
    di = cv2.distanceTransform(dentro, cv2.DIST_L2, 5)
    do = cv2.distanceTransform(1 - dentro, cv2.DIST_L2, 5)
    d = np.where(dentro > 0, di - 0.5, -(do - 0.5))
    borda = np.abs(d) < 1.5
    d = np.where(borda, np.clip((alfa_ - 0.5) * 3.0, -1.5, 1.5), d)   # na borda vale o alfa da arte (bordas macias ficam)
    return cv2.GaussianBlur(d.astype(np.float32), (0, 0), 0.7)


sd_f = sdf(a_f)
sd_o = sdf(a_o)
SDK = 3.0
SDKF = 1.0   # canal do cabelo cheio: alcance de 128 px (o shader infla o volume a partir dessa distância)
enc = lambda d: np.clip(128 + d * SDK, 0, 255)
ZF0, ZF1 = -0.12, 0.26
zf8 = np.clip((zf3 - ZF0) / (ZF1 - ZF0), 0, 1) * 255
vol = np.dstack([zf8, enc(sd_o), np.clip(128 + sd_f * SDKF, 0, 255)])          # BGR em disco: B = zf, G = sdf original, R = sdf cheio
cv2.imwrite(os.path.join(p, 'rig2-vol.png'), vol.clip(0, 255).round().astype(np.uint8))
# elipse de profundidade por linha: largura da silhueta cheia (suavizada) e o fundo sempre cobrindo o crânio
CX0 = 0.505
NH, HY0, HY1 = 96, 0.0, 0.72
ext = np.zeros(H)
for y in range(H):
    xs_ = np.nonzero(a_f[y] > 0.5)[0]
    if len(xs_):
        ext[y] = max(abs(xs_.min() / W - CX0), abs((xs_.max() + 1) / W - CX0))
ext = cv2.GaussianBlur(ext.reshape(-1, 1).astype(np.float32), (0, 0), 10).ravel()
KZ = 0.85
cab3 = []
for i in range(NH):
    yv = HY0 + (HY1 - HY0) * i / (NH - 1)
    yi = min(H - 1, int(round(yv * H)))
    e = max(float(ext[yi]), 0.03)
    zm = -0.03 - 0.06 * float(sst3(0.30, 0.06, yv))
    hdv = float(phd[yi] * dome[yi]) if SK0 < yv < SK1 else 0.0
    rz = max(KZ * e, hdv + 0.05 + zm)
    cab3.append([round(e * 1.06 + 0.012, 5), round(zm, 5), round(rz, 5)])
obs = np.median(base_face[a_face > 0.95], axis=0) / 255.0
pj = json.load(open(os.path.join(p, 'rig2-perfil.json')))
pj.update({'hy0': HY0, 'hy1': HY1, 'nh': NH, 'cab3': cab3, 'zf0': ZF0, 'zf1': ZF1, 'sdk': SDK, 'sdkf': SDKF,
           'corObs': [float(obs[2]), float(obs[1]), float(obs[0])],
           'cranio': {'y0': SK0, 'y1': SK1, 'domoY': DOMO_Y, 'domoR': DOMO_R}})
json.dump(pj, open(os.path.join(p, 'rig2-perfil.json'), 'w'))
msk = a_o > 0.5
print('volume: zf3 min/max %.3f %.3f | ytop centro %.0f | area cheia/original %.0f/%.0f | obsidiana %s' % (
    float(zf3[msk].min()), float(zf3[msk].max()), float(ytop_f[int(CX0 * W)]), float(a_f.sum()), float(a_o.sum()), np.round(obs, 3)))
print('cab3 amostras', [cab3[i] for i in (0, 20, 40, 60, 80, 95)])
prv = np.hstack([cv2.resize(cor_f * (0.35 + 0.65 * a_f[..., None]), (512, 512)), cv2.resize(vol, (512, 512))])
cv2.imwrite(os.path.join(p, 'rig2-vol-prova.png'), prv.clip(0, 255).astype(np.uint8))
