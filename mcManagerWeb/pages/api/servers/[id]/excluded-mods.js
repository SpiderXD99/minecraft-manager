const { exec } = require('child_process');
const { promisify } = require('util');
const { readConfig } = require('../../../../lib/docker-server-manager');

const execAsync = promisify(exec);

// Parse mc-image-helper log lines for excluded mods
// Format: [mc-image-helper] HH:MM:SS.mmm INFO  : Excluding mod file 'NAME' (slug) due to configuration
function parseExcludedMods(logs) {
  const regex = /\[mc-image-helper\].*Excluding mod file '([^']+)' \(([^)]+)\) due to configuration/g;
  const excluded = [];
  const seen = new Set();

  let match;
  while ((match = regex.exec(logs)) !== null) {
    const name = match[1];
    const slug = match[2];
    if (!seen.has(slug)) {
      seen.add(slug);
      excluded.push({
        name,
        slug,
        curseforgeUrl: `https://www.curseforge.com/minecraft/mc-mods/${slug}`,
      });
    }
  }

  return excluded;
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { id } = req.query;

  try {
    const config = await readConfig();
    const server = config.find(s => s.id === id);

    if (!server) {
      return res.status(404).json({ error: 'Server non trovato' });
    }

    if (!server.modpack || server.modpack.source !== 'curseforge') {
      return res.status(200).json({ excluded: [], supported: false });
    }

    const containerName = `minecraft-server-${id}`;

    let logs = '';
    try {
      // Get all logs from the container (including stopped ones)
      const { stdout } = await execAsync(
        `docker logs ${containerName} 2>&1 | grep "Excluding mod file"`,
        { maxBuffer: 10 * 1024 * 1024 }
      );
      logs = stdout;
    } catch {
      // Container may not exist or have no matching logs
      return res.status(200).json({ excluded: [], supported: true, noLogs: true });
    }

    const excluded = parseExcludedMods(logs);
    return res.status(200).json({ excluded, supported: true });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}
