const METADATA_URL = 'https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml';
const PROMOS_URL = 'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json';

let cache = null;
let cacheTime = 0;
const CACHE_TTL = 60 * 60 * 1000; // 1 ora

async function loadAll() {
  const now = Date.now();
  if (cache && now - cacheTime < CACHE_TTL) return cache;

  const [xmlRes, promoRes] = await Promise.all([
    fetch(METADATA_URL),
    fetch(PROMOS_URL).catch(() => null),
  ]);
  if (!xmlRes.ok) throw new Error('Impossibile leggere le versioni di Forge');
  const xml = await xmlRes.text();
  const promos = promoRes && promoRes.ok ? (await promoRes.json()).promos || {} : {};

  // Ogni <version> ha forma "<mc>-<forge>" (a volte con suffisso -<mc> in coda per le versioni vecchie)
  const byMc = {};
  for (const m of xml.matchAll(/<version>([^<]+)<\/version>/g)) {
    const [mc, ...rest] = m[1].split('-');
    if (!rest.length) continue;
    (byMc[mc] ||= []).push(rest.join('-'));
  }
  cache = { byMc, promos };
  cacheTime = now;
  return cache;
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const mc = String(req.query.mc || '');
  if (!/^\d+(\.\d+){1,2}$/.test(mc)) return res.status(400).json({ error: 'Parametro mc non valido' });

  try {
    const { byMc, promos } = await loadAll();
    res.status(200).json({
      versions: (byMc[mc] || []).slice().reverse(), // dalla più recente
      recommended: promos[`${mc}-recommended`] || null,
      latest: promos[`${mc}-latest`] || null,
    });
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
}
