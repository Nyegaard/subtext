// Decompression that works in Node (zlib) and in browsers (DecompressionStream).

const MAX_OUT = 256 * 1024 * 1024;
let zlib;
const isNode = typeof process !== 'undefined' && !!process.versions?.node;

async function viaStream(u8, format) {
  const ds = new DecompressionStream(format);
  const w = ds.writable.getWriter();
  w.write(u8).catch(() => {});
  w.close().catch(() => {});
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}

/** Raw deflate (zip entries). */
export async function inflateRaw(u8) {
  if (isNode) {
    zlib ??= await import('node:zlib');
    return new Uint8Array(zlib.inflateRawSync(u8, { maxOutputLength: MAX_OUT }));
  }
  return viaStream(u8, 'deflate-raw');
}

/** zlib-wrapped deflate (PDF FlateDecode, PNG zTXt). Lenient about truncated tails. */
export async function inflate(u8) {
  if (isNode) {
    zlib ??= await import('node:zlib');
    return new Uint8Array(
      zlib.inflateSync(u8, { maxOutputLength: MAX_OUT, finishFlush: zlib.constants.Z_SYNC_FLUSH }),
    );
  }
  return viaStream(u8, 'deflate');
}
