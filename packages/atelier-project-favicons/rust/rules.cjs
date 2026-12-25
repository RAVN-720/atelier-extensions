const moduleBytes = new WebAssembly.Module(Buffer.from('__WASM__', 'base64'))
module.exports = function scanLinks(text, emit) {
  // Never retain a fetched page or its backing memory after the scan.
  const guest = new WebAssembly.Instance(moduleBytes, { env: { emit } }).exports
  const pointer = guest.reserve(text.length)
  const units = new Uint16Array(guest.memory.buffer, pointer, text.length)
  for (let i = 0; i < units.length; i++) units[i] = text.charCodeAt(i)
  guest.scan()
}

// Keep address checks independent from the temporary page scan, including
// callbacks that inspect a link while the page input is borrowed.
const address = new WebAssembly.Instance(moduleBytes, { env: { emit() {} } }).exports
module.exports.literal = host => {
  const colon = host.includes(':')
  const zone = colon ? host.indexOf('%') : -1
  const length = Math.min(65, zone < 0 ? host.length : zone)
  const pointer = address.reserve(length)
  const units = new Uint16Array(address.memory.buffer, pointer, length)
  for (let i = 0; i < length; i++) units[i] = host.charCodeAt(i)
  return address.literal(colon)
}
