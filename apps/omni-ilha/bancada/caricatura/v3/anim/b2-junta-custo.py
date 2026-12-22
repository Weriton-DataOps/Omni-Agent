# Junta as medições de custo (offscreen com e sem gl.finish, janela escondida com timer) no b2-custo.json.
# Uso: python b2-junta-custo.py <pasta_medidas> <saida.json>
import json, os, sys
pasta, saida = sys.argv[1], sys.argv[2]
ler = lambda n: json.load(open(os.path.join(pasta, n), encoding='utf-8'))
off0, off1, tim = ler('b2-custo-offscreen-0.json'), ler('b2-custo-offscreen-1.json'), ler('b2-custo-timer-0.json')
for m in (off0, off1, tim):
    m.pop('erros', None)
n1 = off1['cpuPctDeUmNucleoPorTempoAcumulado']
nt = tim['cpuPctDeUmNucleoPorTempoAcumulado']
res = {
    'maquina': 'notebook do Weriton: NVIDIA GeForce GTX 1650 + Intel i5-10500H (6 núcleos / 12 threads); Electron 33.4.11 (do omni-desktop), ANGLE D3D11',
    'tecnica': 'B2 cel-shaded: arte pintada em 3 camadas (cabelo, rosto, aux) 640x640 + 1 passe de fragment shader WebGL2 (curl noise + erosão + fumaça procedural)',
    'resumo': {
        'quadrosEm20s': off1['quadros'], 'fps': off1['fpsMedido'],
        'desenhoMsMedia': off1['desenhoMs']['media'], 'desenhoMsP95': off1['desenhoMs']['p95'],
        'desenhoInclui': 'uniformes + drawArrays + gl.finish (espera a GPU terminar o quadro)',
        'cpuProcessoRenderPctDeUmNucleo': n1.get('render'),
        'cpuProcessoRenderPctDaMaquina_appGetAppMetrics': off1['cpuPctRender']['media'],
        'cpuProcessoGpuPctDeUmNucleo': n1.get('GPU'),
        'memoriaRenderMB_workingSet': off1['memoriaMB']['renderWorkingSet'],
        'memoriaRenderMB_privado': off1['memoriaMB']['renderPrivado'],
        'memoriaGpuProcessoMB_workingSet': off1['memoriaMB']['gpuProcessoWorkingSet'],
        'texturasNaGpuMB': round(3 * 640 * 640 * 4 * 1.33 / 1048576, 1),
    },
    'leitura': [
        'percentCPUUsage do app.getAppMetrics já vem dividido pelos 12 núcleos lógicos (0,55 = 0,55% da máquina = ~6,6% de um núcleo), conferido pelo cumulativeCPUUsage.',
        'Janela escondida comum segura requestAnimationFrame em ~1 fps, por isso a medida principal é offscreen:true + setFrameRate(60), que roda rAF a 60 fps de verdade sem mostrar janela.',
        'O offscreen copia cada quadro da GPU para a CPU (evento paint): isso infla GPU e Browser e não existe na ilha de verdade. A variante timer (janela escondida comum, setInterval 60 Hz) mostra o piso: render ' + str(nt.get('render')) + '% e GPU ' + str(nt.get('GPU')) + '% de um núcleo. O custo real na ilha visível fica entre as duas.',
        'O desenho em si fica abaixo da resolução do performance.now (~0,1 ms): o shader é um passe só em 400x400 (160 mil pixels).',
    ],
    'medidas': {'offscreen_comFinish_principal': off1, 'offscreen_semFinish': off0, 'janelaEscondida_timer60Hz_semFinish': tim},
}
json.dump(res, open(saida, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print(json.dumps(res['resumo'], ensure_ascii=False))
