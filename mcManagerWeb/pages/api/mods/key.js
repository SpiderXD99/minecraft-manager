const { isCurseforgeConfigured, setCurseforgeApiKey } = require('../../../lib/mods-api');

// La chiave non viene mai restituita al client: GET espone solo se è configurata
export default async function handler(req, res) {
  if (req.method === 'GET') {
    return res.status(200).json({ configured: isCurseforgeConfigured() });
  }

  if (req.method === 'PUT') {
    try {
      await setCurseforgeApiKey(req.body?.apiKey);
      return res.status(200).json({ configured: true });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  }

  res.status(405).json({ error: 'Method not allowed' });
}
