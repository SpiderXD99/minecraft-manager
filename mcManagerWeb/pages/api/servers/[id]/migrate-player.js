const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { migratePets } = require('../../../../lib/pet-owner');
const { playerDir, hasPlayerData } = require('../../../../lib/player-dirs');
const { readConfig, isServerRunning, sendCommand, getServerLogs, SERVERS_DIR } = require('../../../../lib/docker-server-manager');

const NAME_RE = /^[A-Za-z0-9_]{1,16}$/;
const UUID_RE = /^[0-9a-f]{32}$/i;

const dashed = (u) => `${u.slice(0, 8)}-${u.slice(8, 12)}-${u.slice(12, 16)}-${u.slice(16, 20)}-${u.slice(20)}`;

// UUID offline = UUID v3 di "OfflinePlayer:<nome>" (come Java UUID.nameUUIDFromBytes)
function offlineUuid(name) {
  const h = crypto.createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  h[6] = (h[6] & 0x0f) | 0x30;
  h[8] = (h[8] & 0x3f) | 0x80;
  return dashed(h.toString('hex'));
}

// UUID premium tramite API Mojang
async function onlineUuid(name) {
  const res = await fetch(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(name)}`);
  if (res.status === 204 || res.status === 404) throw new Error(`Account premium "${name}" non trovato su Mojang`);
  if (!res.ok) throw new Error(`Errore API Mojang (${res.status})`);
  const data = await res.json();
  if (!data.id || !UUID_RE.test(data.id)) throw new Error('Risposta Mojang non valida');
  return dashed(data.id.toLowerCase());
}

async function findWorldDir(serverDir) {
  try {
    const props = await fs.readFile(path.join(serverDir, 'server.properties'), 'utf8');
    const m = props.match(/^level-name=(.*)$/m);
    const name = m && m[1].trim();
    if (name && !name.includes('..') && !path.isAbsolute(name)) {
      await fs.access(path.join(serverDir, name));
      return name;
    }
  } catch {}
  const entries = await fs.readdir(serverDir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (await hasPlayerData(path.join(serverDir, e.name))) return e.name;
  }
  return 'world';
}

// Nomi dei giocatori connessi ora (server acceso). null se non determinabile.
async function onlineNames(serverId) {
  try {
    await sendCommand(serverId, 'list');
    await new Promise(r => setTimeout(r, 600));
    const logs = await getServerLogs(serverId, 30);
    for (let i = logs.length - 1; i >= 0; i--) {
      const m = logs[i].match(/players? online:?\s*(.*)$/i);
      if (m) return m[1].split(',').map(n => n.trim().toLowerCase()).filter(Boolean);
    }
  } catch {}
  return null;
}

async function exists(p) { try { await fs.access(p); return true; } catch { return false; } }

// Elenco file legati a un UUID nel mondo
async function filesFor(worldDir, uuid) {
  const pd = await playerDir(worldDir, 'playerdata');
  const adv = await playerDir(worldDir, 'advancements');
  const st = await playerDir(worldDir, 'stats');
  return [
    ['playerdata', path.join(pd, `${uuid}.dat`)],
    ['playerdata (old)', path.join(pd, `${uuid}.dat_old`)],
    ['advancements', path.join(adv, `${uuid}.json`)],
    ['stats', path.join(st, `${uuid}.json`)],
  ];
}

async function resolvePair(body) {
  const { playerName, direction = 'online-to-offline', targetName } = body;
  if (!NAME_RE.test(playerName || '')) throw new Error('Nome giocatore non valido');
  const tName = targetName || playerName;
  if (!NAME_RE.test(tName)) throw new Error('Nome di destinazione non valido');

  if (direction === 'online-to-offline') {
    return { from: await onlineUuid(playerName), to: offlineUuid(tName), fromName: playerName, toName: tName };
  }
  if (direction === 'offline-to-online') {
    return { from: offlineUuid(playerName), to: await onlineUuid(tName), fromName: playerName, toName: tName };
  }
  throw new Error('Direzione non valida');
}

async function patchJsonList(file, from, to, toName, backup) {
  // Aggiorna ops/whitelist: se esiste una voce per `from` e non per `to`, aggiunge quella per `to`
  try {
    const list = JSON.parse(await fs.readFile(file, 'utf8'));
    const src = list.find(e => e.uuid?.toLowerCase() === from);
    if (!src || list.some(e => e.uuid?.toLowerCase() === to)) return false;
    await backup(file);
    list.push({ ...src, uuid: to, name: toName });
    await fs.writeFile(file, JSON.stringify(list, null, 2));
    return true;
  } catch { return false; }
}

// Verifica che i giocatori indicati non siano connessi (server acceso)
async function assertNotOnline(id, names) {
  if (!(await isServerRunning(id))) return;
  const online = await onlineNames(id);
  if (online === null) throw httpError(409, 'Impossibile verificare i giocatori connessi: operazione annullata.');
  const busy = names.map(n => n.toLowerCase()).filter(n => online.includes(n));
  if (busy.length) throw httpError(409, `Il giocatore ${busy.join(', ')} è connesso al server: fallo uscire e riprova.`);
}

function httpError(status, message, extra = {}) {
  return Object.assign(new Error(message), { status, extra });
}

const backupsRoot = (serverDir) => path.join(serverDir, 'migration-backups');
const BACKUP_ID_RE = /^[A-Za-z0-9_.-]+$/;

async function listBackups(serverDir) {
  const root = backupsRoot(serverDir);
  const dirs = await fs.readdir(root).catch(() => []);
  const out = [];
  for (const d of dirs) {
    try {
      const m = JSON.parse(await fs.readFile(path.join(root, d, 'manifest.json'), 'utf8'));
      out.push({ id: d, ...m, restoredAt: m.restoredAt || null });
    } catch {}
  }
  return out.sort((x, y) => (y.createdAt || '').localeCompare(x.createdAt || ''));
}

async function chownLike(ref, target) {
  try { const { uid, gid } = await fs.stat(ref); await fs.chown(target, uid, gid); } catch {}
}

async function restoreBackup(id, serverDir, backupId) {
  if (!BACKUP_ID_RE.test(backupId || '')) throw httpError(400, 'ID backup non valido');
  const dir = path.join(backupsRoot(serverDir), backupId);
  let manifest;
  try { manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8')); }
  catch { throw httpError(404, 'Backup non trovato'); }
  if (manifest.restoredAt) throw httpError(409, 'Questo backup è già stato ripristinato');

  if (manifest.entries.some(e => e.path.endsWith('.mca')) && await isServerRunning(id)) {
    throw httpError(409, 'Questo backup contiene dati degli animali (mondo): ferma il server prima di ripristinarlo.');
  }
  await assertNotOnline(id, [manifest.fromName, manifest.toName].filter(Boolean));

  const restored = [];
  for (const entry of manifest.entries) {
    const abs = path.join(serverDir, entry.path);
    if (!abs.startsWith(serverDir + path.sep)) continue; // difesa path traversal
    if (entry.action === 'created') {
      await fs.rm(abs, { force: true }); // il file non esisteva prima: rimuovi
    } else if (entry.action === 'overwritten') {
      await fs.copyFile(path.join(dir, 'files', entry.path), abs);
      await chownLike(path.dirname(abs), abs);
    }
    restored.push(entry.path);
  }
  manifest.restoredAt = new Date().toISOString();
  await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return restored;
}

export default async function handler(req, res) {
  const { id } = req.query;
  const config = await readConfig();
  if (!config.find(s => s.id === id)) return res.status(404).json({ error: 'Server non trovato' });

  const serverDir = path.join(SERVERS_DIR, id, 'minecraft-server');

  if (req.method === 'GET') {
    return res.status(200).json({ backups: await listBackups(serverDir) });
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const body = req.body || {};

    // --- Ripristino / eliminazione di un backup ---
    if (body.action === 'restore') {
      const restored = await restoreBackup(id, serverDir, body.backupId);
      return res.status(200).json({ success: true, restored });
    }
    if (body.action === 'delete-backup') {
      if (!BACKUP_ID_RE.test(body.backupId || '')) throw httpError(400, 'ID backup non valido');
      await fs.rm(path.join(backupsRoot(serverDir), body.backupId), { recursive: true, force: true });
      return res.status(200).json({ success: true });
    }

    // --- Migrazione ---
    const { dryRun = false, overwrite = false, copyOpsWhitelist = true, migratePets: wantPets = true } = body;
    const worldDir = path.join(serverDir, await findWorldDir(serverDir));
    const pair = await resolvePair(body);

    const sources = await filesFor(worldDir, pair.from);
    const targets = await filesFor(worldDir, pair.to);
    const plan = [];
    for (let i = 0; i < sources.length; i++) {
      plan.push({
        label: sources[i][0],
        sourceExists: await exists(sources[i][1]),
        targetExists: await exists(targets[i][1]),
        src: sources[i][1],
        dst: targets[i][1],
      });
    }
    // Animali domestici (cani, gatti, cavalli...) con il vecchio UUID come proprietario
    const petScan = wantPets ? await migratePets(worldDir, pair.from, pair.to, { write: false }) : { total: 0, files: [], skippedChunks: 0 };
    const summary = {
      from: pair.from, to: pair.to,
      files: plan.map(({ label, sourceExists, targetExists }) => ({ label, sourceExists, targetExists })),
      pets: { total: petScan.total, regionFiles: petScan.files.length, skippedChunks: petScan.skippedChunks },
    };

    if (dryRun) return res.status(200).json({ dryRun: true, ...summary });

    await assertNotOnline(id, [pair.fromName, pair.toName]);

    if (!plan.some(p => p.sourceExists) && !petScan.total) {
      throw httpError(404, 'Nessun dato trovato per il giocatore di origine', summary);
    }
    if (!overwrite && plan.some(p => p.sourceExists && p.targetExists)) {
      throw httpError(409, 'Esistono già dati per l\'account di destinazione (abilita "sovrascrivi")', { conflict: true, ...summary });
    }

    // Backup: salva lo stato precedente di ogni file che stiamo per toccare
    const backupId = `${new Date().toISOString().replace(/[:.]/g, '-')}_${pair.fromName}_to_${pair.toName}`;
    const backupDir = path.join(backupsRoot(serverDir), backupId);
    const entries = [];
    const record = async (abs) => {
      const rel = path.relative(serverDir, abs);
      if (entries.some(e => e.path === rel)) return;
      if (await exists(abs)) {
        const copy = path.join(backupDir, 'files', rel);
        await fs.mkdir(path.dirname(copy), { recursive: true });
        await fs.copyFile(abs, copy);
        entries.push({ path: rel, action: 'overwritten' });
      } else {
        entries.push({ path: rel, action: 'created' });
      }
    };
    const writeManifest = () => fs.writeFile(path.join(backupDir, 'manifest.json'), JSON.stringify({
      createdAt: new Date().toISOString(), from: pair.from, to: pair.to,
      fromName: pair.fromName, toName: pair.toName, direction: body.direction || 'online-to-offline', entries,
    }, null, 2));
    await fs.mkdir(backupDir, { recursive: true });

    const copied = [];
    const extras = [];
    try {
      for (const p of plan) {
        if (!p.sourceExists) continue;
        await record(p.dst);
        await fs.copyFile(p.src, p.dst);
        await chownLike(path.dirname(p.dst), p.dst);
        copied.push(p.label);
      }
      if (copyOpsWhitelist) {
        for (const f of ['ops.json', 'whitelist.json']) {
          if (await patchJsonList(path.join(serverDir, f), pair.from, pair.to, pair.toName, record)) extras.push(f);
        }
      }
    } catch (err) {
      await writeManifest(); // anche se fallisce a metà, il backup resta ripristinabile
      throw httpError(500, `Migrazione fallita a metà (${err.message}). Ripristina il backup ${backupId}.`, { backupId });
    }

    // Animali: richiede server fermo, altrimenti il server riscrive le entità caricate in memoria
    let pets = { migrated: 0, skippedReason: null };
    if (petScan.total) {
      if (await isServerRunning(id)) {
        pets.skippedReason = 'Server acceso: gli animali non sono stati migrati. Ferma il server e ripeti la migrazione per trasferirli.';
      } else {
        try {
          const r = await migratePets(worldDir, pair.from, pair.to, { write: true, beforeWrite: record });
          pets.migrated = r.total;
        } catch (err) {
          await writeManifest();
          throw httpError(500, `Migrazione animali fallita (${err.message}). Ripristina il backup ${backupId}.`, { backupId });
        }
      }
    }
    await writeManifest();

    return res.status(200).json({ success: true, copied, extras, pets, backupId, ...summary });
  } catch (error) {
    return res.status(error.status || 400).json({ error: error.message, ...(error.extra || {}) });
  }
}
