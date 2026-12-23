// Writes the few NBT files the visit prepares before the server starts (gzip, like Minecraft's own .dat files).
import zlib from 'node:zlib';

const LONG = Symbol('long');
const INTS = Symbol('ints');
const DOUBLE = Symbol('double');
export const long = (value) => ({ [LONG]: BigInt(value) });
export const ints = (values) => ({ [INTS]: values });
export const doubles = (values) => values.map((value) => ({ [DOUBLE]: value }));

const number = (size, write) => { const b = Buffer.alloc(size); write(b); return b; };
const int = (value) => number(4, (b) => b.writeInt32BE(value));
const string = (value) => { const text = Buffer.from(value); return Buffer.concat([number(2, (b) => b.writeUInt16BE(text.length)), text]); };

// [tag type, bytes]: strings, whole numbers (int), long(), ints(), doubles(), lists of one type and compounds.
function encode(value) {
  if (typeof value === 'string') return [8, string(value)];
  if (Number.isInteger(value)) return [3, int(value)];
  if (Array.isArray(value)) {
    const items = value.map(encode);
    if (items.some(([type]) => type !== items[0][0])) throw new Error('an NBT list holds one type');
    return [9, Buffer.concat([Buffer.from([items[0]?.[0] ?? 0]), int(items.length), ...items.map(([, bytes]) => bytes)])];
  }
  if (value !== null && typeof value === 'object') {
    if (LONG in value) return [4, number(8, (b) => b.writeBigInt64BE(value[LONG]))];
    if (DOUBLE in value) return [6, number(8, (b) => b.writeDoubleBE(value[DOUBLE]))];
    if (INTS in value) return [11, Buffer.concat([int(value[INTS].length), ...value[INTS].map(int)])];
    return [10, Buffer.concat([...Object.entries(value).map(([key, child]) => {
      const [type, bytes] = encode(child);
      return Buffer.concat([Buffer.from([type]), string(key), bytes]);
    }), Buffer.from([0])])];
  }
  throw new Error(`no NBT type for ${value}`);
}

export const nbtFile = (root) => zlib.gzipSync(Buffer.concat([Buffer.from([10, 0, 0]), encode(root)[1]]));
