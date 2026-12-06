// Minimal OSC 1.0 encoder/decoder (nok til Companion)
function readString(buf, off) {
  let end = off;
  while (end < buf.length && buf[end] !== 0) end++;
  const s = buf.toString('utf8', off, end);
  return [s, (end + 4) & ~3];
}

function decodeMessage(buf) {
  let [address, off] = readString(buf, 0);
  if (off >= buf.length) return { address, args: [] };
  let tags;
  [tags, off] = readString(buf, off);
  const args = [];
  for (const t of tags.slice(1)) {
    switch (t) {
      case 'i': args.push(buf.readInt32BE(off)); off += 4; break;
      case 'f': args.push(buf.readFloatBE(off)); off += 4; break;
      case 'd': args.push(buf.readDoubleBE(off)); off += 8; break;
      case 'h': args.push(Number(buf.readBigInt64BE(off))); off += 8; break;
      case 's': { let s; [s, off] = readString(buf, off); args.push(s); break; }
      case 'T': args.push(true); break;
      case 'F': args.push(false); break;
      case 'N': args.push(null); break;
      case 'b': { const n = buf.readInt32BE(off); off += 4 + ((n + 3) & ~3); break; }
      default: break;
    }
  }
  return { address, args };
}

function decode(buf) {
  try {
    if (buf.toString('ascii', 0, 7) === '#bundle') {
      const out = [];
      let off = 16;
      while (off + 4 <= buf.length) {
        const size = buf.readInt32BE(off); off += 4;
        out.push(...decode(buf.subarray(off, off + size)));
        off += size;
      }
      return out;
    }
    return [decodeMessage(buf)];
  } catch {
    return [];
  }
}

function str(s) {
  const b = Buffer.from(s, 'utf8');
  const total = (b.length + 4) & ~3;
  const out = Buffer.alloc(total);
  b.copy(out);
  return out;
}

function encode(address, args = []) {
  const parts = [str(address), str(',' + args.map((a) => a.type).join(''))];
  for (const a of args) {
    if (a.type === 'i') { const b = Buffer.alloc(4); b.writeInt32BE(a.value); parts.push(b); }
    else if (a.type === 'f') { const b = Buffer.alloc(4); b.writeFloatBE(a.value); parts.push(b); }
    else if (a.type === 's') parts.push(str(String(a.value)));
  }
  return Buffer.concat(parts);
}

module.exports = { decode, encode };
