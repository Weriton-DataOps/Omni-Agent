# Monta o c3d.html final (arquivo único): c3d-fonte.html + texturas de tex/ embutidas como data URI.
# uso: c3d-monta.py
import os, base64
c = os.path.dirname(os.path.abspath(__file__))
def uri(nome, tipo):
    with open(os.path.join(c, 'tex', nome), 'rb') as f: return 'data:%s;base64,%s' % (tipo, base64.b64encode(f.read()).decode('ascii'))
js = 'window.C3D_TEX = {\n  cor: "%s",\n  campo: "%s"\n};' % (uri('cor.webp', 'image/webp'), uri('campo.png', 'image/png'))
with open(os.path.join(c, 'c3d-fonte.html'), encoding='utf-8') as f: html = f.read()
marca = '<script src="c3d-tex.js"></script>'
assert marca in html
html = html.replace(marca, '<script>\n// texturas do cabelo geradas por c3d-textura.py a partir da arte B2 (pintura de frente e campo de distância)\n' + js + '\n</script>')
with open(os.path.join(c, 'c3d.html'), 'w', encoding='utf-8', newline='\n') as f: f.write(html)
print('c3d.html', os.path.getsize(os.path.join(c, 'c3d.html')) // 1024, 'KB')
