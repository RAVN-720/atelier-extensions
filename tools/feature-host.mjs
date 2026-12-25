// Pure Node feature kernels have no imports or shared mutable state.
export const policy = ({ wasm }) => new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(wasm, 'base64'))).exports
