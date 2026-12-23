const fs = require('fs').promises;
const path = require('path');

// Minecraft >= 26.x: world/players/{data,stats,advancements}
// Versioni precedenti: world/{playerdata,stats,advancements}
const NEW = { playerdata: 'data', stats: 'stats', advancements: 'advancements' };

async function exists(p) { try { await fs.access(p); return true; } catch { return false; } }

// kind: 'playerdata' | 'stats' | 'advancements'
async function playerDir(worldAbs, kind) {
  const modern = path.join(worldAbs, 'players', NEW[kind]);
  if (await exists(modern)) return modern;
  return path.join(worldAbs, kind);
}

async function hasPlayerData(worldAbs) {
  return (await exists(path.join(worldAbs, 'players', 'data'))) || (await exists(path.join(worldAbs, 'playerdata')));
}

module.exports = { playerDir, hasPlayerData };
