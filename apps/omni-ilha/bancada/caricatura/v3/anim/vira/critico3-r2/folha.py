import sys, json
from PIL import Image, ImageDraw
# uso: folha.py saida.png "x0,y0,x1,y1" escala colunas f1 f2 ...
base = r'C:\Users\wp.santos\Documents\Omni\apps\omni-ilha\bancada\caricatura\v3\anim\vira\critico3-r2\q'
out, box, esc, cols = sys.argv[1], [int(v) for v in sys.argv[2].split(',')], float(sys.argv[3]), int(sys.argv[4])
fr = [int(v) for v in sys.argv[5:]]
w = int((box[2]-box[0])*esc); h = int((box[3]-box[1])*esc)
rows = (len(fr)+cols-1)//cols
img = Image.new('RGB', (cols*w, rows*(h+18)), (40, 40, 40))
d = ImageDraw.Draw(img)
for i, f in enumerate(fr):
    im = Image.open(f'{base}\\f{f:03d}.png').convert('RGB').crop(box).resize((w, h), Image.LANCZOS)
    x = (i % cols)*w; y = (i//cols)*(h+18)
    img.paste(im, (x, y+18))
    d.text((x+4, y+3), f'q{f}  t={f/30:.2f}s', fill=(255, 255, 0))
img.save(out)
print(out, img.size)

