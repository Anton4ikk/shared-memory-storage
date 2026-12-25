export const CHECKPOINT_INTERVAL = 8;
export const MAX_DELTA_BYTES = 65536;
// Reverse delta: big-endian prefix/suffix lengths, followed by old middle.
export function reverseDelta(oldBytes, newBytes) {
  let prefix = 0, suffix = 0;
  const min = Math.min(oldBytes.length, newBytes.length);
  while (prefix < min && oldBytes[prefix] === newBytes[prefix]) prefix++;
  while (suffix < min-prefix && oldBytes[oldBytes.length-suffix-1] === newBytes[newBytes.length-suffix-1]) suffix++;
  const length = 8 + oldBytes.length-prefix-suffix;
  if (length >= oldBytes.length) return null;
  const patch = new Uint8Array(length);
  const view = new DataView(patch.buffer);
  view.setUint32(0,prefix); view.setUint32(4,suffix);
  patch.set(oldBytes.subarray(prefix,oldBytes.length-suffix),8);
  return patch;
}
export function applyDelta(newBytes, patch, length) {
  if (patch.length < 8 || length > 1048576) throw Error("Invalid revision delta.");
  const view = new DataView(patch.buffer,patch.byteOffset,patch.byteLength);
  const prefix=view.getUint32(0), suffix=view.getUint32(4);
  if (prefix+suffix>newBytes.length || prefix+suffix+patch.length-8!==length) throw Error("Invalid revision delta.");
  const out=new Uint8Array(length);
  out.set(newBytes.subarray(0,prefix));
  out.set(patch.subarray(8),prefix);
  if(suffix) out.set(newBytes.subarray(newBytes.length-suffix),length-suffix);
  return out;
}
