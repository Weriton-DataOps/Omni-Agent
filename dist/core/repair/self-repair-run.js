export const SELF_REPAIR_STAGE_IDS = [
    'daily-scan',
    'failure-automation',
    'delegation-reconciliation',
    'historical-turn-reconciliation',
    'system-audit',
    'personality-eval',
    'operational-release',
    'durable-missions',
    'operational-learning'
];
// Contrato v3 (EN3.4; r34 P1-6, 08·R5, Q5): a manutenção declara as 6 etapas que o hook de
// varredura executa, na ordem dele.
export const SELF_REPAIR_PROFILES = {
    reconciliation: [
        'failure-automation',
        'delegation-reconciliation',
        'historical-turn-reconciliation'
    ],
    maintenance: [
        'daily-scan',
        'system-audit',
        'personality-eval',
        'operational-release',
        'durable-missions',
        'operational-learning'
    ]
};
// Contrato v2, o da 0.44.2: a manutenção com 4 etapas. Serve só para ler e manter o arquivo que a
// raiz antiga também lê; perfil cujas etapas mudaram no v3 não é gravado nele.
export const SELF_REPAIR_PROFILES_V2 = {
    reconciliation: SELF_REPAIR_PROFILES.reconciliation,
    maintenance: [
        'daily-scan',
        'system-audit',
        'personality-eval',
        'operational-release'
    ]
};
const KNOWN_STAGE_IDS = new Set(SELF_REPAIR_STAGE_IDS);
export function summarizeSelfRepairRun(profile, stages, profiles = SELF_REPAIR_PROFILES) {
    const expectedStages = Object.hasOwn(profiles, profile) ? profiles[profile] : undefined;
    if (!expectedStages)
        throw new Error(`Perfil de autocorrecao desconhecido: ${String(profile)}.`);
    const seen = new Set();
    const observed = new Map();
    for (const item of stages) {
        if (!KNOWN_STAGE_IDS.has(item.stage))
            throw new Error(`Etapa de autocorrecao desconhecida: ${item.stage}.`);
        if (!expectedStages.includes(item.stage)) {
            throw new Error(`Etapa ${item.stage} nao pertence ao perfil ${profile}.`);
        }
        if (seen.has(item.stage))
            throw new Error(`Etapa de autocorrecao duplicada: ${item.stage}.`);
        seen.add(item.stage);
        if (!['fulfilled', 'rejected'].includes(item.status)) {
            throw new Error(`Estado de etapa de autocorrecao desconhecido: ${String(item.status)}.`);
        }
        observed.set(item.stage, item.status);
    }
    const missingStageIds = expectedStages.filter((stage) => !observed.has(stage));
    if (missingStageIds.length > 0) {
        throw new Error(`Perfil ${profile} sem etapas obrigatorias: ${missingStageIds.join(', ')}.`);
    }
    const failedStageIds = expectedStages.filter((stage) => observed.get(stage) === 'rejected');
    const completedStages = expectedStages.length - failedStageIds.length;
    return {
        profile,
        status: failedStageIds.length === 0 ? 'healthy' : 'degraded',
        completedStages,
        failedStages: failedStageIds.length,
        failedStageIds
    };
}
