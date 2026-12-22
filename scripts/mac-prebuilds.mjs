// npm ci installs optional binaries for the host CPU only. Keep the list
// shared by cross-build preparation and verification of the actual app.
export function macPrebuilds(arch) {
  const llama = arch === 'arm64' ? 'mac-arm64-metal' : 'mac-x64'
  return {
    [`@koromix/koffi-darwin-${arch}`]: `darwin_${arch}/koffi.node`,
    [`@reflink/reflink-darwin-${arch}`]: `reflink.darwin-${arch}.node`,
    [`@napi-rs/canvas-darwin-${arch}`]: `skia.darwin-${arch}.node`,
    [`@node-llama-cpp/${llama}`]: `bins/${llama}/llama-addon.node`,
  }
}
