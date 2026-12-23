const { normalizeSubdomain } = require('./utils');
const { MC_SUBDOMAIN_PREFIX } = require('./constants');

const BASE_DOMAIN = process.env.BASE_DOMAIN;

if (!BASE_DOMAIN) {
  throw new Error('BASE_DOMAIN environment variable is required. Please set it in your .env file.');
}

// mc-router espone una REST API di gestione a caldo su questa porta (API_BINDING=:8080
// in docker-compose.yml), raggiungibile dal servizio minecraft-manager sulla stessa
// rete Docker. Permette di aggiungere/rimuovere singole rotte senza riavviare il
// container, evitando di interrompere le connessioni di tutti gli altri server.
const MC_ROUTER_API_URL = process.env.MC_ROUTER_API_URL || 'http://mc-router:8080';

/**
 * Calcola hostname (serverAddress) e backend per un server
 */
function getServerRoute(server) {
  const subdomain = server.subdomain || normalizeSubdomain(server.name || server.id);
  const serverAddress = `${subdomain}.${MC_SUBDOMAIN_PREFIX}.${BASE_DOMAIN}`;
  const backend = `minecraft-server-${server.id}:25565`;
  return { serverAddress, backend };
}

/**
 * Genera la stringa MAPPING per docker-compose (usata solo come fallback di
 * persistenza in docker-compose.override.yml, non per operazioni live)
 */
function generateMappingString(servers) {
  const mappings = servers.map(server => {
    const { serverAddress, backend } = getServerRoute(server);
    return `${serverAddress}=${backend}`;
  });

  return mappings.join(',');
}

/**
 * Scrive docker-compose.override.yml con i mapping aggiornati, come fallback
 * per quando mc-router viene ricreato per altri motivi (reboot host, deploy
 * manuale). NON riavvia il container: è solo persistenza su disco.
 */
async function persistMappingFallback(servers) {
  const fs = require('fs').promises;
  const path = require('path');
  const yaml = require('yaml');

  const mappingString = generateMappingString(servers);

  const override = {
    services: {
      'mc-router': {
        environment: {
          MAPPING: mappingString
        }
      }
    }
  };

  const projectRoot = process.env.PROJECT_ROOT || path.join(process.cwd(), '..');
  const overridePath = path.join(projectRoot, 'docker-compose.override.yml');
  const yamlContent = yaml.stringify(override);

  await fs.writeFile(overridePath, yamlContent, 'utf8');

  return mappingString;
}

/**
 * Aggiunge/aggiorna una singola rotta su mc-router via REST API, a caldo.
 * Non tocca le altre rotte né riavvia il container.
 */
async function syncRoute(server) {
  const { serverAddress, backend } = getServerRoute(server);

  try {
    const res = await fetch(`${MC_ROUTER_API_URL}/routes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverAddress, backend }),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    console.log(`✅ Rotta mc-router aggiornata: ${serverAddress} -> ${backend}`);
  } catch (error) {
    console.warn(`⚠️  Impossibile aggiornare la rotta mc-router per ${serverAddress}:`, error.message);
  }

  return { serverAddress, backend };
}

/**
 * Rimuove una singola rotta da mc-router via REST API, a caldo.
 */
async function removeRoute(server) {
  const { serverAddress } = getServerRoute(server);

  try {
    const res = await fetch(`${MC_ROUTER_API_URL}/routes/${encodeURIComponent(serverAddress)}`, {
      method: 'DELETE',
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(`HTTP ${res.status}`);
    }
    console.log(`✅ Rotta mc-router rimossa: ${serverAddress}`);
  } catch (error) {
    console.warn(`⚠️  Impossibile rimuovere la rotta mc-router per ${serverAddress}:`, error.message);
  }
}

/**
 * Allinea tutte le rotte di mc-router allo stato desiderato (usata solo
 * all'avvio dell'app): legge le rotte correnti via API e aggiunge/rimuove
 * solo le differenze, senza mai riavviare il container.
 */
async function reconcileRoutes(servers) {
  // Persisti comunque il fallback su disco per un'eventuale ricreazione del container
  await persistMappingFallback(servers).catch(err => {
    console.warn('⚠️  Impossibile scrivere docker-compose.override.yml:', err.message);
  });

  const desired = new Map(servers.map(server => {
    const { serverAddress, backend } = getServerRoute(server);
    return [serverAddress, backend];
  }));

  let current = [];
  try {
    const res = await fetch(`${MC_ROUTER_API_URL}/routes`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    // mc-router GET /routes ritorna { "host": "backend", ... }
    current = Object.entries(data || {});
  } catch (error) {
    console.warn('⚠️  Impossibile leggere le rotte correnti da mc-router (verrà riprovato al prossimo avvio):', error.message);
    return;
  }

  const currentMap = new Map(current);

  // Aggiungi/aggiorna le rotte desiderate mancanti o cambiate
  for (const [serverAddress, backend] of desired) {
    if (currentMap.get(serverAddress) !== backend) {
      try {
        const res = await fetch(`${MC_ROUTER_API_URL}/routes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ serverAddress, backend }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        console.log(`✅ Rotta mc-router aggiornata: ${serverAddress} -> ${backend}`);
      } catch (error) {
        console.warn(`⚠️  Impossibile aggiornare la rotta mc-router per ${serverAddress}:`, error.message);
      }
    }
  }

  // Rimuovi le rotte non più desiderate
  for (const [serverAddress] of currentMap) {
    if (!desired.has(serverAddress)) {
      try {
        const res = await fetch(`${MC_ROUTER_API_URL}/routes/${encodeURIComponent(serverAddress)}`, { method: 'DELETE' });
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
        console.log(`✅ Rotta mc-router obsoleta rimossa: ${serverAddress}`);
      } catch (error) {
        console.warn(`⚠️  Impossibile rimuovere la rotta obsoleta ${serverAddress}:`, error.message);
      }
    }
  }
}

module.exports = {
  generateMappingString,
  syncRoute,
  removeRoute,
  reconcileRoutes,
};
