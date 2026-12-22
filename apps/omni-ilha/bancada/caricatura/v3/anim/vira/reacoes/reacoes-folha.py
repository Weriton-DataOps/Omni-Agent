"""Monta a grade das reacoes/emanatas a partir das gravacoes individuais.

  reacoes-folha.py video <raiz> <saida_dir> <colunas> <celula> nome1,nome2,...  [rotulo1|rotulo2|...]
      le <raiz>/<nome>/0001.png.. e escreve <saida_dir>/0001.png.. (um quadro de grade por quadro gravado)
  reacoes-folha.py foto  <raiz> <saida.png> <colunas> <celula> nome1,nome2,...  <quadro> [rotulos]
      uma grade parada com o quadro <quadro> (1-based) de cada gravacao

Rotulo embaixo de cada celula (fonte Segoe UI, aceita acento). Python: python -E -P.
"""
import os, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont

FUNDO, TINTA, FAIXA = (20, 21, 24), (222, 222, 226), 26


def fonte(px):
    for f in ('segoeui.ttf', 'arial.ttf'):
        try:
            return ImageFont.truetype(os.path.join(os.environ.get('WINDIR', r'C:\Windows'), 'Fonts', f), px)
        except OSError:
            pass
    return ImageFont.load_default()


def grade(ims, rotulos, cols, cel, fn):
    lin = (len(ims) + cols - 1) // cols
    out = Image.new('RGB', (cols * cel, lin * (cel + FAIXA)), FUNDO)
    d = ImageDraw.Draw(out)
    for k, (im, r) in enumerate(zip(ims, rotulos)):
        x, y = (k % cols) * cel, (k // cols) * (cel + FAIXA)
        out.paste(im.resize((cel, cel), Image.LANCZOS), (x, y))
        w = d.textlength(r, font=fn)
        d.text((x + (cel - w) / 2, y + cel + 3), r, fill=TINTA, font=fn)
    return out


def main():
    modo, raiz, saida, cols, cel, nomes = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), int(sys.argv[5]), sys.argv[6].split(',')
    resto = sys.argv[7:]
    fn = fonte(15)
    if modo == 'foto':
        q = int(resto[0]); rot = resto[1].split('|') if len(resto) > 1 else nomes
        ims = [Image.open(os.path.join(raiz, n, '%04d.png' % q)).convert('RGB') for n in nomes]
        grade(ims, rot, cols, cel, fn).save(saida)
        print('ok', saida)
        return
    rot = resto[0].split('|') if resto else nomes
    os.makedirs(saida, exist_ok=True)
    nq = min(len([f for f in os.listdir(os.path.join(raiz, n)) if f[:4].isdigit()]) for n in nomes)
    for i in range(1, nq + 1):
        ims = [Image.open(os.path.join(raiz, n, '%04d.png' % i)).convert('RGB') for n in nomes]
        grade(ims, rot, cols, cel, fn).save(os.path.join(saida, '%04d.png' % i))
    print('ok', nq, 'quadros', saida)


if __name__ == '__main__':
    main()
