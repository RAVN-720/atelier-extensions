// React Aria scrolls to the current option when a listbox opens. jsdom lacks CSS.escape.
if (typeof window !== 'undefined' && typeof globalThis.CSS?.escape !== 'function') {
  globalThis.CSS = { ...globalThis.CSS, escape: (value: string) => String(value).replace(/[^a-zA-Z0-9_-]/g, char => `\\${char}`) } as typeof CSS
}
