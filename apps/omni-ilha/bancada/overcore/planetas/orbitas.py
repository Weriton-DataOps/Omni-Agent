"""Overcore: buraco negro limpo (g-buraco-limpo.png) + órbitas desenhadas aqui, cruzando o plano do disco,
com a metade de trás passando por trás do buraco e a da frente por cima. Os planetas são recortados da
f-edita3-1.png e girados para a borda acesa sempre olhar para o buraco. Saída: overcore-orbitas.png (RGBA)
e prova-orbitas.png (no degradê do card, grande e em 54 px)."""
import cv2, numpy as np, sys
d = sys.argv[1] if len(sys.argv) > 1 else "."
S = 2048
limpo = cv2.imread(f"{d}/g-buraco-limpo.png").astype(np.float32)
fonte = cv2.imread(f"{d}/f-edita3-1.png").astype(np.float32)
C = np.array([1023.0, 981.0])            # centro da sombra

# --- buraco: alfa do brilho + sombra opaca (o miolo não pode virar rosquinha) ---
lum = limpo.max(axis=2)
a_bh = np.clip((lum - 6) / 90, 0, 1)
escuro = (lum < 28).astype(np.uint8)
k, lab, st, cen = cv2.connectedComponentsWithStats(escuro)
i = min(range(1, k), key=lambda j: np.hypot(*(cen[j] - C)) if st[j, cv2.CC_STAT_AREA] > 2000 and st[j, cv2.CC_STAT_AREA] < S * S * .1 else 1e9)
som = cv2.GaussianBlur(cv2.dilate((lab == i).astype(np.uint8) * 255, np.ones((9, 9), np.uint8)), (0, 0), 3).astype(np.float32) / 255
a_bh = np.maximum(a_bh, som)

# --- planetas: desenhados aqui (os recortados traziam riscos das órbitas velhas por cima). Esfera escura,
# luz quente vindo do buraco (um pouco de trás, então a parte acesa é um crescente), faixas de textura e
# uma atmosfera fina na borda acesa. A luz é recalculada a cada posição: na animação ela acompanha.
rng = np.random.default_rng(7)
PLANETAS = [
    dict(r=120, tom=(255, 170, 90), base=(34, 24, 20), faixas=7),    # âmbar grande
    dict(r=96, tom=(235, 150, 95), base=(26, 22, 22), faixas=11),    # rochoso escuro
    dict(r=71, tom=(255, 205, 140), base=(36, 28, 22), faixas=5),    # dourado pálido
    dict(r=62, tom=(240, 125, 70), base=(30, 20, 18), faixas=9),     # ferrugem
]
for p in PLANETAS:
    p["fase"] = rng.uniform(0, 6.28, 3); p["tom"] = np.array(p["tom"][::-1], np.float32); p["base"] = np.array(p["base"][::-1], np.float32)

def desenha_planeta(p, r, luz2d):
    m = int(r * 1.5); t = 2 * m + 1
    yy, xx = (np.mgrid[:t, :t].astype(np.float32) - m) / r
    rr = np.hypot(xx, yy)
    dentro = rr < 1
    nz = np.sqrt(np.clip(1 - rr ** 2, 0, 1))
    L = np.array([luz2d[0], luz2d[1], -0.35]); L /= np.linalg.norm(L)
    lam = np.clip(xx * L[0] + yy * L[1] + nz * L[2], 0, 1)
    f0, f1, f2 = p["fase"]
    tex = 0.82 + 0.18 * np.sin(yy * p["faixas"] + 0.9 * np.sin(xx * 3 + f0) + f1) * np.cos(xx * 2.1 + f2)
    lado0 = np.clip((xx * L[0] + yy * L[1]) / np.maximum(rr, 1e-3), 0, 1)
    fres = (1 - nz) ** 2.5 * lado0 ** 1.2                         # borda acesa estourando, como no 1
    corpo = p["base"] * (0.4 + 0.3 * nz)[..., None] + p["tom"] * (lam ** 0.6 * tex * 1.9 + fres * 1.1)[..., None]
    borda = np.clip((1 - rr) * r / 1.5, 0, 1)                     # antisserrilhado
    cor = corpo * borda[..., None]
    # atmosfera: anel fino só do lado aceso
    lado = np.clip((xx * L[0] + yy * L[1]) / np.maximum(rr, 1e-3), 0, 1)
    atm = np.exp(-np.abs(rr - 1) * r / (r * .08 + 3)) * lado ** 1.2
    a_atm = np.clip(atm * 1.2, 0, 1) * (rr >= 1)
    cor = cor + p["tom"][None, None] * a_atm[..., None] * 1.1
    alfa = np.maximum(borda, a_atm)
    return np.clip(cor, 0, 255), alfa
# --- órbitas: plano cruzado com o do disco (disco sobe ~14° à direita; órbita desce ~22°) ---
PHI = np.radians(22)
ORB = [dict(a=820, b=240), dict(a=560, b=165)]
rot = np.array([[np.cos(PHI), -np.sin(PHI)], [np.sin(PHI), np.cos(PHI)]])
def ponto(o, th):
    return C + rot @ np.array([o["a"] * np.cos(th), o["b"] * np.sin(th)])
COR = np.array([110, 185, 255], np.float32)          # dourado (BGR)

def linha(frente):
    tela = np.zeros((S, S), np.float32)
    for o in ORB:
        ths = np.linspace(0, 2 * np.pi, 1400)
        ths = ths[(np.sin(ths) > 0) == frente]     # sin > 0: metade de baixo do plano = a da frente
        pts = np.array([ponto(o, t) for t in ths])
        # quebra onde o laço dá a volta
        partes = np.split(pts, np.where(np.hypot(*np.diff(pts, axis=0).T) > 20)[0] + 1)
        for p in partes:
            cv2.polylines(tela, [np.round(p * 16).astype(np.int32)], False, 1.0, 4, cv2.LINE_AA, shift=4)
    brilho = np.clip(tela * .95 + cv2.GaussianBlur(tela, (0, 0), 7) * 1.4, 0, 1)
    return COR * brilho[..., None] / 255 * 255, brilho

def cola(fundo_c, fundo_a, p, centro, escala, luz):
    v = C - centro; v = v / np.linalg.norm(v)
    cor, al = desenha_planeta(p, p["r"] * escala, v)
    cor = cor * luz
    t = cor.shape[0]
    x0, y0 = int(round(centro[0])) - t // 2, int(round(centro[1])) - t // 2
    sl = (slice(y0, y0 + t), slice(x0, x0 + t))
    fundo_c[sl] = cor + fundo_c[sl] * (1 - al[..., None])
    fundo_a[sl] = al + fundo_a[sl] * (1 - al)

# quem está onde: (planeta, órbita, ângulo); sin < 0 = atrás
POS = [(0, 0, np.radians(28)), (1, 0, np.radians(205)), (2, 1, np.radians(118)), (3, 1, np.radians(318))]

def quadro(pos=POS):
    # trás: linhas de trás + planetas de trás
    c, a = linha(False)
    c = c.copy(); a = a.copy()
    for pi, oi, th in pos:
        if np.sin(th) < 0:
            prof = 0.5 - 0.5 * np.sin(th)              # mais pra trás, menor e mais apagado
            cola(c, a, PLANETAS[pi], ponto(ORB[oi], th), 1 - 0.12 * prof, 1 - 0.25 * prof)
    # buraco por cima do que está atrás
    c = limpo + c * (1 - a_bh[..., None])            # o limpo é cor sobre preto = já pré-multiplicada
    a = a_bh + a * (1 - a_bh)
    # frente
    cf, af = linha(True)
    c = cf + c * (1 - af[..., None]); a = af + a * (1 - af)
    for pi, oi, th in pos:
        if np.sin(th) >= 0:
            cola(c, a, PLANETAS[pi], ponto(ORB[oi], th), 1.0 + 0.06 * np.sin(th), 1.0)
    return c, np.clip(a, 0, 1)

def card(w, h):
    yy, xx = np.mgrid[:h, :w].astype(np.float32)
    top = np.array([0x11, 0x0c, 0x0a], np.float32); bot = np.array([0x0b, 0x0a, 0x0d], np.float32)
    base = top + (bot - top) * (yy / h)[..., None]
    def blob(cx, cy, rx, ry, cor, al):
        r = np.sqrt(((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2)
        return np.array(cor[::-1], np.float32) * (np.clip(1 - r / 0.7, 0, 1) * al)[..., None]
    return np.clip(base + blob(w * .88, -h * .08, 240, 170, (245, 131, 60), .28) + blob(w * .4, h * 1.18, 320, 200, (200, 70, 40), .16), 0, 255)

if __name__ == "__main__":
    c, a = quadro()
    cor = np.clip(c / np.maximum(a, 1e-3)[..., None], 0, 255); cor[a < 1e-3] = 0
    rgba = np.dstack([cor, a * 255]).astype(np.uint8)
    cv2.imwrite(f"{d}/overcore-orbitas.png", rgba)
    G = 560
    g = cv2.resize(rgba, (G, G), interpolation=cv2.INTER_AREA).astype(np.float32)
    comp = g[..., :3] * g[..., 3:] / 255 + card(G, G) * (1 - g[..., 3:] / 255)
    t = cv2.resize(rgba, (54, 54), interpolation=cv2.INTER_AREA).astype(np.float32)
    bt = card(160, 90); bt[18:72, 53:107] = t[..., :3] * t[..., 3:] / 255 + bt[18:72, 53:107] * (1 - t[..., 3:] / 255)
    faixa = np.full((90, G, 3), 22, np.float32); faixa[:, (G - 160) // 2:(G + 160) // 2] = bt
    cv2.imwrite(f"{d}/prova-orbitas.png", np.vstack([comp, faixa]).astype(np.uint8))
