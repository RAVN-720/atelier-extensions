const moduleBytes = new WebAssembly.Module(Buffer.from('__WASM__', 'base64'))
module.exports = function scanLinks(text, emit) {
  // Never retain a fetched page or its backing memory after the scan.
  const guest = new WebAssembly.Instance(moduleBytes, { env: { emit } }).exports
  const pointer = guest.reserve(text.length)
  const units = new Uint16Array(guest.memory.buffer, pointer, text.length)
  for (let i = 0; i < units.length; i++) units[i] = text.charCodeAt(i)
  guest.scan()
}
