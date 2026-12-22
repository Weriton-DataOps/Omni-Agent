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
    p["luz0"] = np.degrees(np.arctan2(*(C - p["c"])[::-1]))
    p["d0"] = profundidade(ELI[p["orb"]], p["c"])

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

# buraco: alfa do brilho + sombra opaca (o miolo não pode virar rosquinha)
lp = placa.max(axis=2)
a_bh = np.clip((lp - 6) / 90, 0, 1)
# toda bolsa escura fechada perto do centro (o miolo e o anel escuro entre os dois anéis de fóton) é opaca
toca_borda = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]])))
bolsas = [j for j in range(1, k) if j not in toca_borda and st[j, cv2.CC_STAT_AREA] > 200 and np.hypot(*(cen[j] - C)) < 420]
# e o que o brilho cerca por inteiro também (o vão entre os anéis não é preto puro, ficava meio transparente)
cheio = ((a_bh > 0.5) | np.isin(lab, bolsas)).astype(np.uint8) * 255
fora_m = cheio.copy(); cv2.floodFill(fora_m, None, (0, 0), 128)
cheio = np.where(fora_m == 128, 0, 255).astype(np.uint8)
som = cv2.GaussianBlur(cv2.dilate(np.isin(lab, bolsas).astype(np.uint8) * 255, np.ones((9, 9), np.uint8)) | cv2.erode(cheio, np.ones((5, 5), np.uint8)), (0, 0), 3).astype(np.float32) / 255
a_bh = np.maximum(a_bh, som)
BH_c, BH_a = reduz(placa), reduz(a_bh)

def linha_camada(n, frente):
    cor, perfil, halo = amostra[n]
    e = ELI[n]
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
    return reduz(c), reduz(a)

def sobre(c, a, c2, a2):
    return c2 + c * (1 - a2[..., None]), a2 + a * (1 - a2)

def cola(c, a, p, centro, escala, luz, giro):
    M = cv2.getRotationMatrix2D(((p["spr"].shape[1] - 1) / 2, (p["spr"].shape[0] - 1) / 2), -giro, escala * ESC)
    t = int(np.ceil(p["spr"].shape[0] * escala * ESC)) | 1
    M[:, 2] += (t - p["spr"].shape[0]) / 2
    spr = cv2.warpAffine(p["spr"], M, (t, t), flags=cv2.INTER_LINEAR) * luz
    al = cv2.warpAffine(p["al"], M, (t, t), flags=cv2.INTER_LINEAR)
    cx, cy = centro * ESC
    x0, y0 = int(round(cx - (t - 1) / 2)), int(round(cy - (t - 1) / 2))
    xa, ya, xb, yb = max(x0, 0), max(y0, 0), min(x0 + t, N), min(y0 + t, N)
    if xa >= xb or ya >= yb: return
    s = spr[ya - y0:yb - y0, xa - x0:xb - x0]; sa = al[ya - y0:yb - y0, xa - x0:xb - x0]
    c[ya:yb, xa:xb] = s + c[ya:yb, xa:xb] * (1 - sa[..., None])
    a[ya:yb, xa:xb] = sa + a[ya:yb, xa:xb] * (1 - sa)

L = {(n, f): linha_camada(n, f) for n in ELI for f in (False, True)}
FPS, DUR = 30, 24.0
NT = int(FPS * DUR)
VOLTAS = {"fora": 1, "dentro": 2}

# sentido: na frente o planeta anda da esquerda pra direita
SENT = {}
for n, e in ELI.items():
    ths = np.linspace(0, 2 * np.pi, 360)
    t = ths[np.argmax([profundidade(e, ponto(e, x)) for x in ths])]
    SENT[n] = 1 if ponto(e, t + 0.01)[0] > ponto(e, t)[0] else -1

def quadro(i):
    est = []
    for p in PL:
        th = p["th0"] + SENT[p["orb"]] * 2 * np.pi * VOLTAS[p["orb"]] * i / NT
        q = ponto(ELI[p["orb"]], th)
        dq = profundidade(ELI[p["orb"]], q)
        luz_ang = np.degrees(np.arctan2(*(C - q)[::-1]))
        esc = (1 + 0.12 * dq) / (1 + 0.12 * p["d0"])
        brilho = 1 - 0.22 * max(0.0, -dq)
        est.append((p, q, dq, esc, brilho, luz_ang - p["luz0"]))
    c = np.zeros((N, N, 3), np.float32); a = np.zeros((N, N), np.float32)
    # fundo: de fora atrás, de dentro atrás; buraco; de dentro na frente, de fora na frente
    for n, f in (("fora", False), ("dentro", False)):
        c, a = sobre(c, a, *L[(n, f)])
        for p, q, dq, esc, br, gi in sorted(est, key=lambda t: t[2]):
            if p["orb"] == n and dq <= 0: cola(c, a, p, q, esc, br, gi)
    c, a = sobre(c, a, BH_c, BH_a)
    for n in ("dentro", "fora"):
        c, a = sobre(c, a, *L[(n, True)])
        for p, q, dq, esc, br, gi in sorted(est, key=lambda t: t[2]):
            if p["orb"] == n and dq > 0: cola(c, a, p, q, esc, br, gi)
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
