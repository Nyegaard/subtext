// Minimal zip reader: central directory + stored/deflate entries. No zip64, no encryption.
import { u16, u32, utf8 } from './util.js';
import { inflateRaw } from './inflate.js';

const MAX_ENTRY = 128 * 1024 * 1024;

export function openZip(b) {
  let i = b.length - 22;
  const min = Math.max(0, b.length - 22 - 65535);
  for (; i >= min; i--) {
    if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 5 && b[i + 3] === 6) break;
  }
  if (i < min) return null;
  const total = u16(b, i + 10);
  const cdSize = u32(b, i + 12);
  const cdOff = u32(b, i + 16);
  let p = cdOff;
  // Tolerate data prepended to the archive (self-extractors, polyglots).
  if ((p + 4 > b.length || u32(b, p) !== 0x02014b50) && i - cdSize >= 0 && u32(b, i - cdSize) === 0x02014b50) {
    p = i - cdSize;
  }
  const delta = p - cdOff;
  const entries = [];
  for (let n = 0; n < total && p + 46 <= b.length; n++) {
    if (u32(b, p) !== 0x02014b50) break;
    const flags = u16(b, p + 8);
    const nl = u16(b, p + 28);
    const xl = u16(b, p + 30);
    const cl = u16(b, p + 32);
    entries.push({
      name: utf8(b.subarray(p + 46, p + 46 + nl)),
      method: u16(b, p + 10),
      csize: u32(b, p + 20),
      usize: u32(b, p + 24),
      off: u32(b, p + 42) + delta,
      encrypted: !!(flags & 1),
    });
    p += 46 + nl + xl + cl;
  }
  const map = new Map(entries.map((e) => [e.name, e]));
  return {
    entries,
    get: (name) => map.get(name),
    has: (name) => map.has(name),
    async read(e, limit = MAX_ENTRY) {
      if (e.encrypted) throw new Error('encrypted entry');
      if (e.usize > limit) throw new Error('entry too large');
      const o = e.off;
      if (o + 30 > b.length || u32(b, o) !== 0x04034b50) throw new Error('bad local header');
      const start = o + 30 + u16(b, o + 26) + u16(b, o + 28);
      const data = b.subarray(start, start + e.csize);
      if (e.method === 0) return data;
      if (e.method === 8) return inflateRaw(data);
      throw new Error(`unsupported compression method ${e.method}`);
    },
    /** Read an entry as UTF-8 text, or null when missing/unreadable. */
    async text(name, limit = 64 * 1024 * 1024) {
      const e = map.get(name);
      if (!e) return null;
      try { return utf8(await this.read(e, limit)); } catch { return null; }
    },
  };
}
