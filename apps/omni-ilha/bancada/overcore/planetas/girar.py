"""Overcore girando: base e-mistura-1.png (escolhida em 27/10). Tira os planetas e as órbitas da arte, reajusta
as duas elipses nos pixels das linhas, redesenha as linhas e põe os quatro planetas originais (recortados) para
andar nelas. Metade de cima de cada órbita = atrás (planeta menor, mais apagado, por baixo do brilho do buraco);
de baixo = frente. Órbita de fora dá 1 volta por laço, a de dentro 2 (mais perto, mais rápido). A borda acesa de
cada planeta gira junto para continuar olhando o buraco.
  python girar.py <pasta> diag   -> diag-girar.png (elipses e planetas ajustados) e quadros-girar.png
  python girar.py <pasta> video  -> overcore-girando.webm (1024), overcore-girando-256.webm, prova-girando.mp4"""
import cv2, numpy as np, sys, subprocess
d = sys.argv[1]; modo = sys.argv[2] if len(sys.argv) > 2 else "diag"
img = cv2.imread(f"{d}/e-mistura-1.png").astype(np.float32)
S = img.shape[0]
lum = img.max(axis=2)

# --- elipses: pontos lidos à mão na arte -> ajuste grosso -> pixels de linha perto dela -> ajuste fino ---
MAO = {
    "fora": [(130, 1000), (1800, 880), (1100, 487), (900, 1445), (210, 1210), (1710, 690), (440, 1350), (640, 540)],
    "dentro": [(300, 960), (1665, 860), (1000, 565), (920, 1335), (450, 740), (1520, 1160), (1490, 655), (420, 1180)],
}
fino = lum - cv2.morphologyEx(lum, cv2.MORPH_OPEN, np.ones((15, 15), np.uint8))   # estrutura fina e clara
linha_px = fino > 45

def raster(e, esp=1):
    m = np.zeros((S, S), np.uint8)
    cv2.ellipse(m, (tuple(map(float, e[0])), tuple(map(float, e[1])), float(e[2])), 255, esp, cv2.LINE_8)
    return m

ELI = {}
for nome, pts in MAO.items():
    e = cv2.fitEllipse(np.array(pts, np.float32) * 1.06)
    for raio in (40, 14, 6):
        dist = cv2.distanceTransform(255 - raster(e), cv2.DIST_L2, 5)
        ys, xs = np.where(linha_px & (dist < raio))
        e = cv2.fitEllipse(np.stack([xs, ys], 1).astype(np.float32))
    ELI[nome] = e

def ponto(e, th):
    (cx, cy), (w, h), ang = e; a = np.radians(ang)
    x, y = w / 2 * np.cos(th), h / 2 * np.sin(th)
    return np.array([cx + x * np.cos(a) - y * np.sin(a), cy + x * np.sin(a) + y * np.cos(a)])

def profundidade(e, p):   # -1 fundo (topo da elipse) .. +1 frente (base)
    (cx, cy), (w, h), ang = e; a = np.radians(ang)
    eixos = [(np.array([np.cos(a), np.sin(a)]), w / 2), (np.array([-np.sin(a), np.cos(a)]), h / 2)]
    m, r = min(eixos, key=lambda t: t[1])
    if m[1] < 0: m = -m
    return float(np.dot(p - np.array([cx, cy]), m) / r)

# --- centro do buraco: componente escura mais central ---
escuro = (lum < 28).astype(np.uint8)
k, lab, st, cen = cv2.connectedComponentsWithStats(escuro)
ok = [j for j in range(1, k) if 2000 < st[j, cv2.CC_STAT_AREA] < S * S * .1]
ib = min(ok, key=lambda j: np.hypot(*(cen[j] - S / 2)))
C = cen[ib]

# --- planetas: medidos à mão em recorte ampliado (o corpo é quase preto, limiar não acha a borda) ---
PL = [dict(c=np.array(c, np.float64), r=float(r), orb=o) for c, r, o in
      [((1703, 665), 129, "fora"), ((348, 1348), 140, "fora"), ((435, 813), 49, "dentro"), ((1567, 1264), 53, "dentro")]]

# --- linhas das órbitas: máscara de cada uma (para apagar e para medir a cor e a espessura) ---
dist = {n: cv2.distanceTransform(255 - raster(e), cv2.DIST_L2, 5) for n, e in ELI.items()}
for p in PL:   # θ inicial: ponto da elipse mais perto do centro do planeta
    ths = np.linspace(0, 2 * np.pi, 3600, endpoint=False)
    pts = np.array([ponto(ELI[p["orb"]], t) for t in ths])
    p["th0"] = ths[np.argmin(np.hypot(*(pts - p["c"]).T))]

# órbitas do movimento: círculos inclinados em torno do centro do disco, cruzando o plano dele (a de dentro passa
# por trás do miolo e volta pela frente do anel de baixo; a de fora some atrás do brilho de cima)
D = np.array([1024.0, 1018.0])
ORB = {"fora": ((D[0], D[1]), (2 * 830, 2 * 290), -11.0), "dentro": ((D[0], D[1]), (2 * 590, 2 * 165), 15.0)}
TH0 = [0.35, 0.35 + np.pi, 2.2, 2.2 + np.pi]
for p, t in zip(PL, TH0): p["th0"] = t

disco_pl = np.zeros((S, S), np.uint8)
for p in PL: cv2.circle(disco_pl, tuple(np.round(p["c"]).astype(int)), int(p["r"] * 1.35 + 10), 255, -1)
apaga = (np.minimum(dist["fora"], dist["dentro"]) < 26).astype(np.uint8) * 255 | disco_pl   # linha + todo o brilho dela
# o inpaint costura com a névoa vizinha (zerar deixava faixas pretas na névoa do disco)
remendo = cv2.inpaint(img.clip(0, 255).astype(np.uint8), apaga, 9, cv2.INPAINT_TELEA).astype(np.float32)
placa = np.where((apaga > 0)[..., None], remendo, img)

# perfil da linha original (cor no miolo e brilho em volta), longe do disco e dos planetas
amostra = {}
regiao = (disco_pl == 0) & (np.abs(np.arange(S)[:, None] - C[1]) > 380)
for n in ELI:
    nucleo = img[(dist[n] < 1.5) & regiao & (lum > 60)]
    perfil = [float(np.median(lum[(dist[n] >= r) & (dist[n] < r + 1) & regiao])) for r in range(0, 16)]
    halo = img[(dist[n] >= 5) & (dist[n] < 10) & regiao & (lum > 15)]
    amostra[n] = (np.median(nucleo, axis=0), perfil, np.median(halo, axis=0))
# a de dentro é fina demais para o ajuste medir o perfil: usa o da de fora, um pouco mais fraco
amostra["dentro"] = (amostra["dentro"][0], [x * 0.85 for x in amostra["fora"][1]], amostra["fora"][2])

# --- recortes dos planetas (com o risco da órbita que passava por cima retocado) ---
for p in PL:
    r = p["r"]; m = int(r * 1.35); cx, cy = np.round(p["c"]).astype(int)
    rec = img[cy - m:cy + m + 1, cx - m:cx + m + 1].clip(0, 255).astype(np.uint8)
    risco = cv2.dilate(((np.minimum(dist["fora"], dist["dentro"]) < 16) & linha_px)[cy - m:cy + m + 1, cx - m:cx + m + 1].astype(np.uint8) * 255, np.ones((7, 7), np.uint8))
    yy, xx = np.mgrid[-m:m + 1, -m:m + 1]
    dd = np.hypot(xx - (p["c"][0] - cx), yy - (p["c"][1] - cy))
    rec = cv2.inpaint(rec, risco, 5, cv2.INPAINT_TELEA).astype(np.float32)
    al = np.clip((r + 1.5 - dd) / 2.5, 0, 1)
    corpo = rec * al[..., None]
    # halo da borda acesa, sintetizado do próprio corpo (o original vinha riscado pelas órbitas)
    h = cv2.GaussianBlur(corpo, (0, 0), r * 0.07) * np.array([0.45, 0.75, 1.0], np.float32) * 1.1 * (1 - al[..., None])
    ah = np.clip(h.max(axis=2) / 110, 0, 1)
    p["spr"] = corpo + h; p["al"] = al + ah * (1 - al)       # cor pré-multiplicada
    # para reacender em 3D: relevo (crateras) e a cor do lado aceso da arte
    lb = rec.max(axis=2); dent = al > 0.5
    det = lb - cv2.GaussianBlur(lb, (0, 0), r * 0.12)
    p["det"] = np.clip(det / (det[dent].std() + 1e-3), -2.5, 2.5).astype(np.float32)
    cl = np.median(rec[dent & (lb >= np.percentile(lb[dent], 92))], axis=0)
    # a luz é do disco (laranja), não o branco estourado do realce da arte
    p["cor"] = (0.15 * cl / cl.max() + 0.85 * np.array([0.16, 0.46, 1.0])).astype(np.float32) * 0.9
    p["luz0"] = np.degrees(np.arctan2(*(C - p["c"])[::-1]))
    p["d0"] = 0.0

if modo == "diag":
    v = img.copy()
    for n, e in ELI.items():
        cv2.ellipse(v, e, (255, 255, 0) if n == "fora" else (255, 0, 255), 2)
    for p in PL:
        cv2.circle(v, tuple(np.round(p["c"]).astype(int)), int(p["r"]), (0, 255, 0), 2)
        cv2.circle(v, tuple(np.round(ponto(ELI[p["orb"]], p["th0"])).astype(int)), 8, (0, 0, 255), -1)
    cv2.circle(v, tuple(np.round(C).astype(int)), 10, (0, 255, 0), -1)
    cv2.imwrite(f"{d}/diag-girar.png", cv2.resize(np.hstack([v, placa]), (2048, 1024)).clip(0, 255).astype(np.uint8))
    print("C", C, "\nELI", ELI)
    for p in PL: print(p["orb"], p["c"].round(1), round(p["r"], 1), "th0", round(np.degrees(p["th0"]), 1), "prof", round(p["d0"], 2))
    for n, (cor, perfil, halo) in amostra.items(): print(n, "cor", cor.round(0), "halo", halo.round(0), "perfil", [round(x) for x in perfil])

# --- montagem ---
ESC = 0.5                                     # trabalha em 1024
N = int(S * ESC)
def reduz(x): return cv2.resize(x, (N, N), interpolation=cv2.INTER_AREA)

# buraco: a cor é emissão (soma por cima) e o alfa de saída vem só do brilho; o que esconde quem passa atrás é
# outra máscara (OCC), cheia no miolo e nos anéis. Assim o miolo apaga o planeta sem virar placa preta no card.
yy, xx = np.mgrid[:S, :S].astype(np.float32)
borda = np.clip((1.0 - np.sqrt(((xx - D[0]) / 760) ** 2 + ((yy - D[1]) / 430) ** 2)) / 0.12, 0, 1)
placa = placa * borda[..., None]
lp = placa.max(axis=2)
a_bh = np.clip((lp - 6) / 90, 0, 1)
dentro_r = np.hypot(xx - C[0], yy - C[1]) < 400
ys, xs = np.where((lp > 70) & dentro_r)
casca = np.zeros((S, S), np.uint8)
cv2.fillConvexPoly(casca, cv2.convexHull(np.stack([xs, ys], 1).astype(np.int32)), 255)
casca = cv2.GaussianBlur(cv2.erode(casca, np.ones((25, 25), np.uint8)), (0, 0), 12).astype(np.float32) / 255
occ = np.maximum(casca, np.clip((lp - 10) / 45, 0, 1))
OCC = reduz(occ)
BH_c, BH_a = reduz(placa), reduz(a_bh)
FPS, DUR = 30, 24.0

# --- anéis vivos ---
# disco horizontal: poeira em rotação kepleriana (perto do núcleo gira mais rápido) modulando o brilho da arte, sem
# trocá-la. Anel de cima: o mesmo fluxo, reflexos correndo pela curva e erupções de plasma saindo da borda (proeminências).
rng = np.random.default_rng(7)
yy2, xx2 = np.mgrid[:N, :N].astype(np.float32)
CD = np.array([1030.0, 1040.0]) * ESC; CS = np.array([1030.0, 1010.0]) * ESC
du, dv = xx2 - CD[0], (yy2 - CD[1]) / 0.12
RD, FD = np.hypot(du, dv), np.arctan2(dv, du)
WD = np.clip((370 - RD) / 40, 0, 1) * np.clip((RD - 90) / 30, 0, 1)
dxa, dya = xx2 - CS[0], yy2 - CS[1]
RA, FA = np.hypot(dxa / 1.13, dya), np.arctan2(dya, dxa)      # o anel é um pouco mais largo que alto
WA = np.exp(-((RA - 125) / 36) ** 2) * np.clip(-dya / 35, 0, 1)

def textura(nr, na, faixa, grumo):
    def camada(sa, sr):
        t = rng.standard_normal((nr, na)).astype(np.float32)
        t = cv2.GaussianBlur(np.hstack([t, t, t]), (0, 0), sigmaX=sa, sigmaY=sr)[:, na:2 * na]
        return t / t.std()
    t = 0.6 * camada(*faixa) + 0.8 * camada(*grumo)     # faixas longas de poeira + grumos que se veem andar
    return (t / t.std()).astype(np.float32)

# o disco é achatado (0.12): no raio do plano, estrutura fina vira sub-pixel na tela e serrilha; por isso as faixas são largas
TD, TA = textura(256, 1024, (50, 6), (16, 9)), textura(128, 1024, (45, 2), (22, 2.5))
OMD = (2 * np.pi / 6) * (110 / np.maximum(RD, 110)) ** 1.5
OMA = np.full_like(RA, 2 * np.pi / 14)

def fluxo(T, R, F, rmax, om, t):
    nr, na = T.shape
    my = np.clip(R * (nr / rmax), 0, nr - 1).astype(np.float32)
    def amostra(tt):
        return cv2.remap(T, (((F + om * tt) / (2 * np.pi) * na) % na).astype(np.float32), my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
    w = t / DUR    # funde com a volta anterior: o quadro final cai no primeiro
    return ((1 - w) * amostra(t) + w * amostra(t - DUR)) / np.sqrt(w * w + (1 - w) ** 2)

GL = [(0.4, 1, 118), (2.6, 2, 138), (4.4, 3, 128)]        # reflexos: fase, voltas por ciclo, raio
EV = [dict(t0=DUR * k / 9 + rng.uniform(0, 1.5), f=rng.uniform(-2.75, -0.4), jato=(k % 3 == 0), vida=rng.uniform(2.0, 3.2),
           h=rng.uniform(22, 42), d=rng.uniform(0.07, 0.13), s=rng.uniform(0, 6.28)) for k in range(9)]
Y0, Y1, X0, X1 = 250, 545, 250, 780
BR, LA, VE = (np.array(v, np.float32) for v in ((220, 245, 255), (70, 165, 255), (30, 80, 225)))

def borda(f):   # ponto na borda de fora do anel de cima e a normal pra fora
    return CS + np.array([170 * np.cos(f), 150 * np.sin(f)]), np.array([np.cos(f), np.sin(f)])

def plasma(t):
    e = np.zeros((Y1 - Y0, X1 - X0), np.float32)
    off = np.array([X0, Y0])
    for ev in EV:
        idade = (t - ev["t0"]) % DUR
        if idade > ev["vida"]: continue
        p = idade / ev["vida"]
        b, n = borda(ev["f"])
        clarao = np.exp(-idade / 0.35)
        cv2.circle(e, tuple(np.round((b - off) * 16).astype(int)), int(16 * (3 + 5 * clarao)), float(0.9 * clarao + 0.25), -1, cv2.LINE_AA, 4)
        if ev["jato"]:
            I = (1 - p) ** 1.5 * min(1.0, idade / 0.15)
            for k in range(6):     # bolha de plasma ejetada com rastro que esfria
                q = b + n * (6 + 75 * max(0.0, p - 0.04 * k) ** 0.7)
                cv2.circle(e, tuple(np.round((q - off) * 16).astype(int)), int(16 * (3 + 3 * p) * (1 - 0.12 * k)), float(I * 0.75 ** k), -1, cv2.LINE_AA, 4)
        else:
            I = np.sin(np.pi * p) ** 0.6
            H = ev["h"] * (0.3 + 0.7 * p ** 0.5)
            ss = np.linspace(0, 1, 80)
            for k, fase in enumerate((0.0, 2.1, 4.2)):     # três fios torcidos, que nem plasma preso no campo magnético
                fs = ev["f"] + 1.7 * ev["d"] * (2 * ss - 1) * (1 + 0.1 * k)
                alt = H * np.sin(np.pi * ss) ** 0.8 * (1 - 0.12 * k) + 1.2 * np.sin(4 * np.pi * ss + 3 * idade + ev["s"] + fase)
                pts = np.stack([CS[0] + (168 + alt) * np.cos(fs), CS[1] + (148 + alt) * np.sin(fs)], 1) - off
                cv2.polylines(e, [np.round(pts * 16).astype(np.int32)], False, float(I * (0.8 - 0.2 * k)), 3, cv2.LINE_AA, 4)
    g1, g2 = cv2.GaussianBlur(e, (0, 0), 2.5), cv2.GaussianBlur(e, (0, 0), 8)
    return np.clip(e * 0.7, 0, 1)[..., None] * BR + np.clip(g1 * 2.5, 0, 1.2)[..., None] * LA * 0.85 + np.clip(g2 * 5, 0, 1)[..., None] * VE * 0.6

def buraco(i):
    t = i / FPS
    # exp: clareia mais do que escurece; e onde escurece, a poeira come o azul primeiro (fica mais quente, nunca cinza)
    m = np.exp(0.22 * WD * fluxo(TD, RD, FD, 400, OMD, t) + 0.14 * WA * fluxo(TA, RA, FA, 200, OMA, t))
    c = BH_c * np.clip(m, 0.7, 1.6)[..., None] ** np.array([1.6, 1.2, 1.0], np.float32)
    g = np.zeros((N, N), np.float32)
    for f0, nv, rg in GL:
        fg = f0 - 2 * np.pi * nv * t / DUR
        df = (FA - fg + np.pi) % (2 * np.pi) - np.pi
        g += np.exp(-((RA - rg) / 5) ** 2 - (df * RA / 18) ** 2) * np.clip(-np.sin(fg) / 0.35, 0, 1)
    c = c + (g * WA * 2.4)[..., None] * BR * 0.7
    a = BH_a.copy()
    ce = plasma(t)
    ae = np.clip(ce.max(axis=2) / 180, 0, 1)
    c[Y0:Y1, X0:X1] += ce
    a[Y0:Y1, X0:X1] = a[Y0:Y1, X0:X1] + ae * (1 - a[Y0:Y1, X0:X1])
    return c, a

def linha_camada(n, frente):
    cor, perfil, halo = amostra[n]
    e = ORB[n]
    tela = np.zeros((S, S), np.float32)
    ths = np.linspace(0, 2 * np.pi, 2400)
    pts = np.array([ponto(e, t) for t in ths])
    lado = np.array([profundidade(e, q) > 0 for q in pts]) == frente
    for parte in np.split(np.arange(len(ths)), np.where(np.diff(lado.astype(int)) != 0)[0] + 1):
        if lado[parte[0]] and len(parte) > 1:
            cv2.polylines(tela, [np.round(pts[parte] * 16).astype(np.int32)], False, 1.0, 3, cv2.LINE_AA, shift=4)
    pico = perfil[0]
    nuc = np.clip(tela, 0, 1)
    glow = np.clip(cv2.GaussianBlur(tela, (0, 0), 4) * (perfil[4] / pico) * 5 + cv2.GaussianBlur(tela, (0, 0), 10) * (perfil[10] / pico) * 10, 0, 1)
    # miolo na cor medida, brilho em volta no laranja mais fundo do halo original
    cg = (halo / max(halo.max(), 1) + cor / max(cor.max(), 1)) / 2 * pico
    c = cor[None, None] * (pico / max(cor.max(), 1)) * nuc[..., None] + cg[None, None] * glow[..., None] * (1 - nuc[..., None])
    a = np.clip(np.maximum(nuc * pico / 255 * 1.05, glow * pico / 255), 0, 1)
    if not frente: c, a = c * 0.6, a * 0.6
    return reduz(c), reduz(a)

def sobre(c, a, c2, a2):
    return c2 + c * (1 - a2[..., None]), a2 + a * (1 - a2)

def planeta(p, R, L, k):
    """Esfera de raio R (px de saída) acesa pelo buraco. L = vetor unitário planeta->buraco (x direita, y baixo,
    z para a câmera): atrás do buraco a gente vê a face acesa (cheio), na frente só a borda (minguante)."""
    m = int(np.ceil(R * 1.35)); n = 2 * m + 1
    yy, xx = (np.mgrid[:n, :n].astype(np.float32) - m) / R
    rr = np.hypot(xx, yy)
    al = np.clip((1 - rr) * R / 1.2 + 0.5, 0, 1)
    nz = np.sqrt(np.clip(1 - rr ** 2, 0, 1))
    lam = np.clip((xx * L[0] + yy * L[1] + nz * L[2] + 0.12) / 1.12, 0, 1) ** 1.2
    # o disco é largo, não um ponto: na frente do buraco ainda sobra uma borda acesa do lado dele (minguante)
    lxy = np.array(L[:2]) / (np.hypot(*L[:2]) + 1e-6)
    lam = np.maximum(lam, (1 - nz) ** 2.5 * np.clip(xx * lxy[0] + yy * lxy[1], 0, 1) * 0.9) + 0.05
    tex = np.clip(1 + 0.22 * cv2.resize(p["det"], (n, n), interpolation=cv2.INTER_AREA), 0.5, 1.6)
    corpo = (p["cor"] * 255 * k)[None, None] * (lam * tex)[..., None] + np.array([6, 8, 12], np.float32) * tex[..., None]
    corpo = corpo * al[..., None]
    h = cv2.GaussianBlur(corpo, (0, 0), max(R * 0.07, 0.8)) * np.array([0.45, 0.75, 1.0], np.float32) * 1.1 * (1 - al[..., None])
    ah = np.clip(h.max(axis=2) / 110, 0, 1)
    return corpo + h, al + ah * (1 - al)

def cola(c, a, spr, al, centro):
    t = spr.shape[0]
    cx, cy = centro * ESC
    x0, y0 = int(round(cx - (t - 1) / 2)), int(round(cy - (t - 1) / 2))
    xa, ya, xb, yb = max(x0, 0), max(y0, 0), min(x0 + t, N), min(y0 + t, N)
    if xa >= xb or ya >= yb: return
    s = spr[ya - y0:yb - y0, xa - x0:xb - x0]; sa = al[ya - y0:yb - y0, xa - x0:xb - x0]
    c[ya:yb, xa:xb] = s + c[ya:yb, xa:xb] * (1 - sa[..., None])
    a[ya:yb, xa:xb] = sa + a[ya:yb, xa:xb] * (1 - sa)

L = {(n, f): linha_camada(n, f) for n in ORB for f in (False, True)}
NT = int(FPS * DUR)
VOLTAS = {"fora": 1, "dentro": 2}

# sentido: na frente o planeta anda da esquerda pra direita
SENT = {}
for n, e in ORB.items():
    ths = np.linspace(0, 2 * np.pi, 360)
    t = ths[np.argmax([profundidade(e, ponto(e, x)) for x in ths])]
    SENT[n] = 1 if ponto(e, t + 0.01)[0] > ponto(e, t)[0] else -1

def quadro(i):
    est = []
    for p in PL:
        th = p["th0"] + SENT[p["orb"]] * 2 * np.pi * VOLTAS[p["orb"]] * i / NT
        q = ponto(ORB[p["orb"]], th)
        dq = profundidade(ORB[p["orb"]], q)
        (_, _), (w, h), _ = ORB[p["orb"]]
        z = abs(w / 2 * np.sin(th)) * np.sqrt(max(0.0, 1 - (h / w) ** 2)) * np.sign(dq)   # frente = para a câmera
        P3 = np.array([q[0] - C[0], q[1] - C[1], z])
        Lv = -P3 / np.linalg.norm(P3)
        esc = (1 + 0.16 * dq) * (0.8 if p["orb"] == "fora" else 1.0)
        k = float(np.clip(np.sqrt(650 / np.linalg.norm(P3)), 0.75, 1.3)) * (1 - 0.15 * max(0.0, -dq))
        est.append((p, q, dq, planeta(p, p["r"] * esc * ESC, Lv, k)))
    c = np.zeros((N, N, 3), np.float32); a = np.zeros((N, N), np.float32)
    # fundo: de fora atrás, de dentro atrás; buraco; de dentro na frente, de fora na frente
    for n, f in (("fora", False), ("dentro", False)):
        c, a = sobre(c, a, *L[(n, f)])
        for p, q, dq, (spr, al) in sorted(est, key=lambda t: t[2]):
            if p["orb"] == n and dq <= 0: cola(c, a, spr, al, q)
    c, a = c * (1 - OCC[..., None]), a * (1 - OCC)
    c, a = sobre(c, a, *buraco(i))
    for n in ("dentro", "fora"):
        c, a = sobre(c, a, *L[(n, True)])
        for p, q, dq, (spr, al) in sorted(est, key=lambda t: t[2]):
            if p["orb"] == n and dq > 0: cola(c, a, spr, al, q)
    return c, np.clip(a, 0, 1)

def card(w, h):
    yy, xx = np.mgrid[:h, :w].astype(np.float32)
    top = np.array([0x11, 0x0c, 0x0a], np.float32); bot = np.array([0x0b, 0x0a, 0x0d], np.float32)
    base = top + (bot - top) * (yy / h)[..., None]
    def blob(cx, cy, rx, ry, cor, al):
        r = np.sqrt(((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2)
        return np.array(cor[::-1], np.float32) * (np.clip(1 - r / 0.7, 0, 1) * al)[..., None]
    return np.clip(base + blob(w * .88, -h * .08, 240, 170, (245, 131, 60), .28) + blob(w * .4, h * 1.18, 320, 200, (200, 70, 40), .16), 0, 255)

def bgra(c, a):
    cor = np.clip(c / np.maximum(a, 1e-3)[..., None], 0, 255); cor[a < 1e-3] = 0
    return np.dstack([cor, a * 255]).round().astype(np.uint8)

if modo == "diag":
    fr = [quadro(int(NT * k / 6)) for k in range(6)]
    fundo = card(N, N)
    tiles = [cv2.resize(c + fundo * (1 - a[..., None]), (400, 400), interpolation=cv2.INTER_AREA) for c, a in fr]
    cv2.imwrite(f"{d}/quadros-girar.png", np.vstack([np.hstack(tiles[:3]), np.hstack(tiles[3:])]).clip(0, 255).astype(np.uint8))
    c0, a0 = fr[0]
    orig = reduz(img)
    cv2.imwrite(f"{d}/compara-girar.png", np.hstack([orig, c0]).clip(0, 255).astype(np.uint8))
elif modo == "anel":   # close no buraco em 8 instantes, pra julgar fluxo e plasma sem renderizar o vídeo
    fundo = card(N, N)
    ts = [int(FPS * x) for x in (0.6, 3.4, 5.2, 8.0, 10.7, 13.4, 16.1, 19.0)]
    tiles = []
    for i in ts:
        c, a = sobre(np.zeros((N, N, 3), np.float32), np.zeros((N, N), np.float32), *buraco(i))
        tiles.append((c + fundo * (1 - np.clip(a, 0, 1)[..., None]))[230:620, 150:880])
    cv2.imwrite(f"{d}/anel-girar.png", np.vstack([np.hstack(tiles[:2]), np.hstack(tiles[2:4]), np.hstack(tiles[4:6]), np.hstack(tiles[6:])]).clip(0, 255).astype(np.uint8))
else:
    def ff(saida, lado):
        return subprocess.Popen(["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgra", "-s", f"{lado}x{lado}",
                                 "-r", str(FPS), "-i", "-", "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "22",
                                 "-auto-alt-ref", "0", "-row-mt", "1", saida], stdin=subprocess.PIPE)
    G = 512
    prova = subprocess.Popen(["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{G}x{G}",
                              "-r", str(FPS), "-i", "-", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", f"{d}/prova-girando.mp4"], stdin=subprocess.PIPE)
    grande, peq = ff(f"{d}/overcore-girando.webm", N), ff(f"{d}/overcore-girando-256.webm", 256)
    fundo = card(G, G)
    for i in range(NT):
        c, a = quadro(i)
        q = bgra(c, a)
        grande.stdin.write(q.tobytes())
        peq.stdin.write(cv2.resize(q, (256, 256), interpolation=cv2.INTER_AREA).tobytes())
        cg = cv2.resize(c, (G, G), interpolation=cv2.INTER_AREA); ag = cv2.resize(a, (G, G), interpolation=cv2.INTER_AREA)
        prova.stdin.write((cg + fundo * (1 - ag[..., None])).clip(0, 255).astype(np.uint8).tobytes())
        if i == 0: cv2.imwrite(f"{d}/overcore-girando-poster.png", cv2.resize(q, (256, 256), interpolation=cv2.INTER_AREA))
        if i % 90 == 0: print(i, "/", NT, flush=True)
    for pr in (grande, peq, prova):
        pr.stdin.close(); pr.wait()
    print("ok")
