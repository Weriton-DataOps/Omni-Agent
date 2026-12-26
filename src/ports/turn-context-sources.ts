export interface ContextRetrievalQuery {
  readonly intent: string
  readonly projectId?: string
  readonly taskId?: string
  readonly environmentId?: string
}

export interface OperationalCycleScope {
  readonly sessionId?: string
  readonly projectId?: string
}

export interface ShortcutSelectionQuery extends ContextRetrievalQuery {
  readonly limit: number
}

export interface TurnContextSources {
  loadMemory(home: string): Promise<unknown>
  loadCapabilityCatalog(): Promise<unknown>
  loadPersonality(): Promise<unknown>
  loadBudgetPolicy(): Promise<unknown>
  loadArchitecture(): Promise<unknown>
  // EN5.3 (C4): checkpoints e backlog chegam escopados como o ciclo: própria sessão ou projeto resolvido.
  loadStructuredContext(home: string, scope: OperationalCycleScope): Promise<unknown>
  // EN5.3 (C4): o ciclo do turno chega escopado à própria sessão e ao projeto resolvido.
  loadOperationalCycle(home: string, scope: OperationalCycleScope): Promise<unknown>
  loadShortcuts(home: string): Promise<unknown>
  loadLearnedRules(): Promise<unknown>
  loadLearnedProcedures(): Promise<unknown>
  rankMemories(confirmed: readonly unknown[], query: ContextRetrievalQuery): Promise<unknown>
  selectShortcuts(store: unknown, intent: string, query: ShortcutSelectionQuery): readonly unknown[]
  recordMemoryUsage(home: string, ids: readonly string[]): Promise<unknown>
  recordShortcutUsage(home: string, ids: readonly string[]): Promise<unknown>
  shortHash(value: string): string
  now(): Date
}
