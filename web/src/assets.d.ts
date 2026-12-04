// Wrangler module rules (see wrangler.jsonc) hand these to the Worker bundle:
//   *.wasm -> CompiledWasm  (WebAssembly.Module)
//   *.ttf  -> Data          (ArrayBuffer)
declare module "*.wasm" {
  const mod: WebAssembly.Module;
  export default mod;
}

declare module "*.ttf" {
  const data: ArrayBuffer;
  export default data;
}
