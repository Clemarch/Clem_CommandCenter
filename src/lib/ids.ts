export const uid = (): string => crypto.randomUUID()
export const nowIso = (d: Date = new Date()): string => d.toISOString()
