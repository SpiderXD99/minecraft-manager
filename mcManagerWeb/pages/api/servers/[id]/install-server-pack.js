const path = require('path');
const fs = require('fs').promises;
const fsSync = require('fs');
const unzipper = require('unzipper');
const https = require('https');
const http = require('http');
const {
  readConfig, saveConfig, generateDockerCompose, SERVERS_DIR
} = require('../../../../lib/docker-server-manager');

function getCurseforgeApiKey() {
  try {
    return fsSync.readFileSync('/run/secrets/curseforge_api_key', 'utf-8').trim();
  } catch {}
  return process.env.CURSEFORGE_API_KEY || null;
}

// itzg/minecraft-server gira come uid/gid 1000 di default (nessun PUID/PGID è impostato
// per i server generati da questa app). Il manager invece gira come root nel suo container,
// quindi ogni file/cartella che scrive nel volume dati del server (qui: l'estrazione dello
// zip del server pack) risulterebbe di proprietà di root, bloccando i download/scritture
// del container Minecraft con AccessDeniedException.
const MC_CONTAINER_UID = 1000;
const MC_CONTAINER_GID = 1000;

async function chownRecursive(dir, uid, gid) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  await fs.chown(dir, uid, gid).catch(() => {});
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await chownRecursive(full, uid, gid);
    } else {
      await fs.chown(full, uid, gid).catch(() => {});
    }
  }
}

function formatBytes(bytes) {
  if (!bytes) return '?';
  if (bytes > 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
  if (bytes > 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(0)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

// Download a file tracking progress, following redirects
function downloadFile(url, destPath, onProgress) {
  return new Promise((resolve, reject) => {
    const attempt = (currentUrl, redirectCount = 0) => {
      if (redirectCount > 5) return reject(new Error('Troppi redirect'));
      const lib = currentUrl.startsWith('https') ? https : http;
      lib.get(currentUrl, (res) => {
        if (res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 307) {
          res.resume();
          return attempt(res.headers.location, redirectCount + 1);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        const total = parseInt(res.headers['content-length'] || '0', 10);
        let received = 0;
        const out = fsSync.createWriteStream(destPath);
        res.on('data', chunk => {
          received += chunk.length;
          onProgress(received, total);
        });
        res.pipe(out);
        out.on('finish', () => { out.close(); resolve(); });
        out.on('error', reject);
      }).on('error', reject);
    };
    attempt(url);
  });
}

// Detect root prefix inside ZIP (some packs wrap everything in a folder)
function detectRootPrefix(files) {
  const STD_DIRS = new Set(['mods', 'config', 'defaultconfigs', 'kubejs', 'scripts',
    'resources', 'data', 'libraries', 'local', 'shaderpacks', 'resourcepacks']);
  const tops = new Set();
  for (const f of files) {
    const first = f.path.split('/')[0];
    if (first) tops.add(first);
  }
  // If all top-level entries are under a single non-standard directory, that's the prefix
  if (tops.size === 1) {
    const [only] = tops;
    if (!STD_DIRS.has(only)) return only + '/';
  }
  return '';
}

// Detect Forge/NeoForge version from file listing.
// Prefers exact server/universal JARs over installer JARs.
// Ignores shim JARs (created by itzg at runtime, not from the pack).
function detectForgeVersion(files, prefix) {
  let installerMatch = null;

  for (const f of files) {
    const rel = prefix ? f.path.slice(prefix.length) : f.path;
    const basename = rel.split('/').pop();

    // Skip runtime shims created by itzg (not from server pack)
    if (/^(?:neo)?forge-[\d.]+-[\d.]+-shim\.jar$/i.test(basename)) continue;

    // Prefer exact Forge JARs: forge-1.20.1-47.4.20.jar / forge-1.20.1-47.4.20-universal.jar
    const exact = basename.match(/^(?:neo)?forge-(\d+\.\d+(?:\.\d+)?)-(\d+\.\d+\.\d+)(?:-(?:universal|server))?\.jar$/i);
    if (exact) return { minecraftVersion: exact[1], forgeVersion: exact[2] };

    // Fall back to installer JAR: forge-installer-1.20.1-47.4.20.jar
    if (!installerMatch) {
      const inst = basename.match(/^(?:neo)?forge-installer-(\d+\.\d+(?:\.\d+)?)-(\d+\.\d+\.\d+)\.jar$/i);
      if (inst) installerMatch = { minecraftVersion: inst[1], forgeVersion: inst[2] };
    }
  }

  return installerMatch || {};
}

async function extractServerPack(zipPath, destDir, onProgress) {
  // Directories and files managed by itzg/minecraft-server — skip to avoid conflicts
  const SKIP_ROOTS = new Set([
    'world', 'world_nether', 'world_the_end', 'crash-reports', 'logs', 'backups',
    'libraries',  // Forge manages its own libraries
  ]);
  // Root-level files to skip (startup scripts, Forge installer, server jar)
  const SKIP_ROOT_FILES = /^(run\.(sh|bat)|startserver\.(sh|bat)|server\.jar|user_jvm_args\.txt|win_args\.txt|unix_args\.txt|forge-installer.*\.jar|minecraft_server.*\.jar)$/i;

  const directory = await unzipper.Open.file(zipPath);
  const files = directory.files;

  const prefix = detectRootPrefix(files);
  const { minecraftVersion, forgeVersion } = detectForgeVersion(files, prefix);

  // Clear existing mods dir before extracting fresh from server pack
  const modsDir = path.join(destDir, 'mods');
  try { await fs.rm(modsDir, { recursive: true, force: true }); } catch {}
  await fs.mkdir(modsDir, { recursive: true });

  const total = files.length;
  let done = 0;

  for (const entry of files) {
    const rel = prefix ? entry.path.slice(prefix.length) : entry.path;
    if (!rel) { done++; continue; }

    const parts = rel.split('/');
    const firstDir = parts[0];

    // Skip managed directories
    if (SKIP_ROOTS.has(firstDir)) { done++; continue; }
    // Skip root-level files that itzg manages
    if (parts.length === 1 && entry.type !== 'Directory' && SKIP_ROOT_FILES.test(firstDir)) { done++; continue; }

    const dest = path.join(destDir, rel);

    if (entry.type === 'Directory') {
      await fs.mkdir(dest, { recursive: true });
    } else {
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await new Promise((resolve, reject) => {
        entry.stream()
          .pipe(fsSync.createWriteStream(dest))
          .on('finish', resolve)
          .on('error', reject);
      });
      // Ensure extracted files are writable (ZIP can store read-only permissions)
      await fs.chmod(dest, 0o644);
    }

    done++;
    if (done % 30 === 0) onProgress({ extracted: done, total });
  }

  onProgress({ extracted: total, total });
  return { minecraftVersion, forgeVersion };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  const { id } = req.query;

  // SSE response
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  });

  const send = (data) => {
    try { res.write(`data: ${JSON.stringify(data)}\n\n`); } catch {}
  };

  try {
    const config = await readConfig();
    const serverIndex = config.findIndex(s => s.id === id);
    if (serverIndex === -1) {
      send({ error: 'Server non trovato' });
      return res.end();
    }
    const server = config[serverIndex];

    if (!server.modpack?.serverPackFileId) {
      send({ error: 'Nessun serverPackFileId trovato nella configurazione' });
      return res.end();
    }

    const apiKey = getCurseforgeApiKey();
    if (!apiKey) {
      send({ error: 'CurseForge API key non configurata' });
      return res.end();
    }

    // Fetch server pack file info
    send({ phase: 'init', message: 'Recupero informazioni server pack...' });
    const cfRes = await fetch(
      `https://api.curseforge.com/v1/mods/${server.modpack.projectId}/files/${server.modpack.serverPackFileId}`,
      { headers: { 'x-api-key': apiKey } }
    );
    if (!cfRes.ok) throw new Error(`CurseForge API error: ${cfRes.status}`);
    const cfData = await cfRes.json();
    const fileInfo = cfData.data;
    const downloadUrl = fileInfo.downloadUrl;
    const fileSize = fileInfo.fileLength;

    if (!downloadUrl) throw new Error('Download URL non disponibile per questo server pack');

    send({
      phase: 'init',
      message: `Server pack trovato: ${fileInfo.fileName} (${formatBytes(fileSize)})`,
      fileName: fileInfo.fileName,
      fileSize
    });

    // Download
    const serverDir = path.join(SERVERS_DIR, id);
    const minecraftDataDir = path.join(serverDir, 'minecraft-server');
    const zipPath = path.join(serverDir, '_serverpack_download.zip');

    await fs.mkdir(minecraftDataDir, { recursive: true });

    send({ phase: 'download', message: `Download in corso (${formatBytes(fileSize)})...`, progress: 0, total: fileSize });

    let lastProgressSent = 0;
    await downloadFile(downloadUrl, zipPath, (received, total) => {
      const now = Date.now();
      if (now - lastProgressSent > 500) {
        send({ phase: 'download', progress: received, total: total || fileSize });
        lastProgressSent = now;
      }
    });

    send({ phase: 'download', progress: fileSize, total: fileSize, message: 'Download completato.' });

    // Extract
    send({ phase: 'extract', message: 'Estrazione ZIP in corso...' });

    const { minecraftVersion, forgeVersion } = await extractServerPack(
      zipPath,
      minecraftDataDir,
      ({ extracted, total }) => {
        send({ phase: 'extract', message: `Estrazione: ${extracted}/${total} file...`, progress: extracted, total });
      }
    );

    // Remove downloaded ZIP
    try { await fs.unlink(zipPath); } catch {}

    // Allinea l'owner di tutti i file estratti all'utente non privilegiato del container
    // Minecraft, altrimenti Forge non riesce a leggere/scrivere i file appena creati da root
    send({ phase: 'extract', message: 'Sistemo i permessi dei file...' });
    await chownRecursive(minecraftDataDir, MC_CONTAINER_UID, MC_CONTAINER_GID);

    send({
      phase: 'extract',
      message: `Estrazione completata.${minecraftVersion ? ` MC ${minecraftVersion}` : ''}${forgeVersion ? `, Forge ${forgeVersion}` : ''}`,
    });

    // Update server config
    send({ phase: 'configure', message: 'Aggiornamento configurazione...' });
    config[serverIndex].modpack.useServerPack = true;
    if (minecraftVersion) config[serverIndex].minecraftVersion = minecraftVersion;
    if (forgeVersion) config[serverIndex].modpack.forgeVersion = forgeVersion;
    await saveConfig(config);

    // Regenerate docker-compose
    await generateDockerCompose(id, config[serverIndex]);

    send({
      phase: 'done',
      message: 'Server pack installato. Avvia il server per completare il setup di Forge.',
      minecraftVersion,
      forgeVersion
    });
  } catch (err) {
    send({ error: err.message });
  }

  res.end();
}
