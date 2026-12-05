export const bridge = new Proxy({} as any, { get: (_target, key) => (globalThis as any).atelierView[key] })
export const hostRequest = (name: string, value?: unknown): Promise<any> => bridge.requestHost(name, value)
