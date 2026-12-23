const fs = require('fs').promises;
const path = require('path');
const zlib = require('zlib');
const nbt = require('prismarine-nbt');

// Chiavi NBT che contengono l'UUID del proprietario (animali domestici, cavalli, proiettili...)
const OWNER_KEYS = new Set(['Owner', 'OwnerUUID', 'owner', 'Thrower']);
const LIST_KEYS = new Set(['Trusted']); // volpi: lista di UUID fidati
const SECTOR = 4096;

function uuidToInts(uuid) {
  const hex = uuid.replace(/-/g, '');
  const ints = [];
  for (let i = 0; i < 4; i++) ints.push(Buffer.from(hex.slice(i * 8, i * 8 + 8), 'hex').readInt32BE(0));
  return ints;
}

function intsBuffer(ints) {
  const b = Buffer.alloc(16);
  ints.forEach((v, i) => b.writeInt32BE(v, i * 4));
  return b;
}

const sameInts = (a, b) => Array.isArray(a) && a.length === 4 && a.every((v, i) => v === b[i]);

// Sostituisce ricorsivamente il proprietario nell'albero NBT. Ritorna il numero di sostituzioni.
function replaceOwner(node, fromInts, toInts, fromStr, toStr) {
  let count = 0;
  const swap = (entry) => {
    if (!entry) return false;
    if (entry.type === 'intArray' && sameInts(entry.value, fromInts)) { entry.value = [...toInts]; return true; }
    if (entry.type === 'string' && entry.value.toLowerCase() === fromStr) { entry.value = toStr; return true; }
    return false;
  };
  const walk = (n) => {
    if (!n) return;
    if (n.type === 'compound') {
      for (const [k, child] of Object.entries(n.value)) {
        if (OWNER_KEYS.has(k) && swap(child)) count++;
        else if (LIST_KEYS.has(k) && child.type === 'list') {
          if (child.value.type === 'intArray') {
            child.value.value = child.value.value.map(arr => {
              if (sameInts(arr, fromInts)) { count++; return [...toInts]; }
              return arr;
            });
          }
        } else walk(child);
      }
    } else if (n.type === 'list') {
      const t = n.value.type;
      if (t === 'compound') for (const c of n.value.value) walk({ type: 'compound', value: c });
      else if (t === 'list') for (const l of n.value.value) walk({ type: 'list', value: l });
    }
  };
  walk(node);
  return count;
}

function decompress(type, data) {
  if (type === 1) return zlib.gunzipSync(data);
  if (type === 2) return zlib.inflateSync(data);
  if (type === 3) return data;
  return null; // 4 = LZ4 o esterno: non supportato
}

function compress(type, data) {
  if (type === 1) return zlib.gzipSync(data);
  if (type === 2) return zlib.deflateSync(data);
  return data;
}

// Elabora un file .mca. write=false: solo conteggio. Ritorna { count, skipped }.
async function processRegion(file, fromUuid, toUuid, write) {
  const buf = await fs.readFile(file);
  if (buf.length < 2 * SECTOR) return { count: 0, skipped: 0 };

  const fromInts = uuidToInts(fromUuid), toInts = uuidToInts(toUuid);
  const fromStr = fromUuid.toLowerCase(), toStr = toUuid.toLowerCase();
  const needleInts = intsBuffer(fromInts);
  const needleStr = Buffer.from(fromStr, 'utf8');

  let count = 0, skipped = 0;
  const chunks = []; // { index, sectors, raw (se invariato) | data (nuovo) }
  let changed = false;

  for (let i = 0; i < 1024; i++) {
    const o = i * 4;
    const offset = ((buf[o] << 16) | (buf[o + 1] << 8) | buf[o + 2]) * SECTOR;
    const sectors = buf[o + 3];
    if (!offset || !sectors) continue;
    const length = buf.readUInt32BE(offset);
    const ctype = buf[offset + 4];
    const raw = buf.subarray(offset, offset + SECTOR * sectors);
    const entry = { index: i, raw };
    chunks.push(entry);

    const body = buf.subarray(offset + 5, offset + 4 + length);
    const plain = decompress(ctype, body);
    if (!plain) { skipped++; continue; }
    // prefiltro veloce: parse solo se l'UUID compare nei byte
    if (plain.indexOf(needleInts) === -1 && plain.indexOf(needleStr) === -1) continue;

    const { parsed } = await nbt.parse(plain); // rileva da solo la compressione: qui è non compresso
    const n = replaceOwner(parsed, fromInts, toInts, fromStr, toStr);
    if (!n) continue;
    count += n;
    if (!write) continue;

    const out = compress(ctype, nbt.writeUncompressed(parsed, 'big'));
    const total = 5 + out.length;
    const padded = Buffer.alloc(Math.ceil(total / SECTOR) * SECTOR);
    padded.writeUInt32BE(out.length + 1, 0);
    padded[4] = ctype;
    out.copy(padded, 5);
    entry.raw = padded;
    changed = true;
  }

  if (write && changed) {
    // Ricostruisce il file con le sezioni in sequenza
    const header = Buffer.alloc(SECTOR * 2);
    buf.copy(header, SECTOR, SECTOR, SECTOR * 2); // timestamp invariati
    let cursor = 2;
    const parts = [header];
    for (const c of chunks) {
      const sectors = c.raw.length / SECTOR;
      header[c.index * 4] = (cursor >> 16) & 0xff;
      header[c.index * 4 + 1] = (cursor >> 8) & 0xff;
      header[c.index * 4 + 2] = cursor & 0xff;
      header[c.index * 4 + 3] = sectors;
      parts.push(c.raw);
      cursor += sectors;
    }
    const tmp = `${file}.tmp-migrate`;
    await fs.writeFile(tmp, Buffer.concat(parts));
    try { const st = await fs.stat(file); await fs.chown(tmp, st.uid, st.gid); await fs.chmod(tmp, st.mode); } catch {}
    await fs.rename(tmp, file);
  }
  return { count, skipped };
}

// Cartelle con le entità: 'entities' ovunque; 'region' solo dove non esiste 'entities' (mondi vecchi)
async function findEntityDirs(worldDir, depth = 0) {
  const found = [];
  let entries;
  try { entries = await fs.readdir(worldDir, { withFileTypes: true }); } catch { return found; }
  const names = new Set(entries.filter(e => e.isDirectory()).map(e => e.name));
  if (names.has('entities')) found.push(path.join(worldDir, 'entities'));
  else if (names.has('region')) found.push(path.join(worldDir, 'region'));
  if (depth < 4) {
    for (const n of names) {
      if (['entities', 'region', 'poi', 'players', 'playerdata', 'data', 'datapacks', 'stats', 'advancements'].includes(n)) continue;
      found.push(...await findEntityDirs(path.join(worldDir, n), depth + 1));
    }
  }
  return found;
}

// Scansione/migrazione di tutti gli animali. onFile(file, count) prima di scrivere, per il backup.
async function migratePets(worldDir, fromUuid, toUuid, { write = false, beforeWrite } = {}) {
  const dirs = await findEntityDirs(worldDir);
  const files = [];
  let total = 0, skipped = 0;
  for (const dir of dirs) {
    const names = (await fs.readdir(dir).catch(() => [])).filter(f => f.endsWith('.mca'));
    for (const name of names) {
      const file = path.join(dir, name);
      const { count, skipped: s } = await processRegion(file, fromUuid, toUuid, false);
      skipped += s;
      if (!count) continue;
      if (write) {
        if (beforeWrite) await beforeWrite(file);
        await processRegion(file, fromUuid, toUuid, true);
      }
      files.push({ file, count });
      total += count;
    }
  }
  return { total, files, skippedChunks: skipped };
}

module.exports = { migratePets, uuidToInts, replaceOwner };
