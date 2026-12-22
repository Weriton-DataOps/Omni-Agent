import numpy as np, cv2
base = r'C:\Users\wp.santos\Documents\Omni\apps\omni-ilha\bancada\caricatura\v3\anim\vira\critico3-r2\q'
prev = None; difs = []; red = []
for f in range(300):
    im = cv2.imread(f'{base}\\f{f:03d}.png').astype(np.int32)
    b, g, r = im[..., 0], im[..., 1], im[..., 2]
    red.append(int(((r > g+40) & (r > b)).sum()))
    gray = cv2.cvtColor(im.astype(np.uint8), cv2.COLOR_BGR2GRAY).astype(np.float32)
    if prev is not None:
        d = np.abs(gray-prev)
        face = d[300:720, 180:600]
        difs.append((f, float(d.mean()), float(face.mean())))
    prev = gray
print('vermelho total', sum(red), 'quadros', sum(1 for v in red if v))
a = np.array([x[2] for x in difs])
med = np.median(a)
print('mediana dif rosto', round(med, 3))
# picos relativos aos vizinhos
for i, (f, dm, df) in enumerate(difs):
    viz = [difs[j][2] for j in range(max(0, i-3), min(len(difs), i+4)) if j != i]
    if df > 1.8*np.median(viz) and df > 1.0:
        print('pico', f-1, '->', f, round(df, 2), 'viz', round(float(np.median(viz)), 2))
print(' '.join(f'{f}:{df:.1f}' for f, dm, df in difs))

