const fs = require('fs').promises;
const path = require('path');
const { readConfig, SERVERS_DIR } = require('../../../../lib/docker-server-manager');

function getPropertiesPath(serverId) {
  return path.join(SERVERS_DIR, serverId, 'minecraft-server', 'server.properties');
}

// Parsing minimale del formato server.properties (key=value, righe vuote/commenti ignorati)
function parseProperties(content) {
  const properties = {};
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    properties[trimmed.slice(0, idx)] = trimmed.slice(idx + 1);
  }
  return properties;
}

function serializeProperties(properties) {
  const lines = ['#Minecraft server properties'];
  for (const key of Object.keys(properties).sort()) {
    lines.push(`${key}=${properties[key] ?? ''}`);
  }
  return lines.join('\n') + '\n';
}

export default async function handler(req, res) {
  const { id } = req.query;

  const config = await readConfig();
  const server = config.find(s => s.id === id);
  if (!server) {
    return res.status(404).json({ error: 'Server non trovato' });
  }

  const propsPath = getPropertiesPath(id);

  if (req.method === 'GET') {
    try {
      const content = await fs.readFile(propsPath, 'utf8');
      return res.status(200).json({ properties: parseProperties(content), exists: true });
    } catch {
      return res.status(200).json({ properties: {}, exists: false });
    }
  }

  if (req.method === 'PUT') {
    try {
      const { properties } = req.body || {};
      if (!properties || typeof properties !== 'object') {
        return res.status(400).json({ error: 'Campo "properties" mancante o non valido' });
      }

      // Fondi con eventuali chiavi già presenti nel file ma non gestite dalla UI,
      // così non perdiamo proprietà aggiunte da mod/plugin.
      let current = {};
      try {
        current = parseProperties(await fs.readFile(propsPath, 'utf8'));
      } catch {}

      const merged = { ...current, ...properties };
      const minecraftDataDir = path.dirname(propsPath);
      await fs.mkdir(minecraftDataDir, { recursive: true });
      await fs.writeFile(propsPath, serializeProperties(merged), 'utf8');

      // Se cartella/file non esistevano ancora, allinea l'owner all'utente del
      // container Minecraft (il manager scrive come root nel suo container).
      try {
        const { uid, gid } = await fs.stat(minecraftDataDir);
        await fs.chown(propsPath, uid, gid);
      } catch {}

      return res.status(200).json({ success: true });
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
  }

  res.setHeader('Allow', ['GET', 'PUT']);
  return res.status(405).json({ error: 'Method not allowed' });
}
