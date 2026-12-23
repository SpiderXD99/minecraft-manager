import { useState, useEffect } from 'react';

/**
 * Select della versione di Forge per la versione Minecraft scelta.
 * value '' = automatica (l'immagine usa la versione "recommended").
 */
export default function ForgeVersionSelect({ minecraftVersion, value, onChange, className }) {
  const [data, setData] = useState({ versions: [], recommended: null, latest: null });
  const [loading, setLoading] = useState(false);
  const validMc = minecraftVersion && minecraftVersion !== 'latest';

  useEffect(() => {
    if (!validMc) { setData({ versions: [], recommended: null, latest: null }); return; }
    let cancelled = false;
    setLoading(true);
    fetch(`/api/minecraft/forge-versions?mc=${encodeURIComponent(minecraftVersion)}`)
      .then(r => r.json())
      .then(d => { if (!cancelled) setData({ versions: d.versions || [], recommended: d.recommended, latest: d.latest }); })
      .catch(() => { if (!cancelled) setData({ versions: [], recommended: null, latest: null }); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [minecraftVersion, validMc]);

  if (!validMc) {
    return <small>Seleziona una versione Minecraft specifica per scegliere la versione di Forge.</small>;
  }

  return (
    <select className={className} value={value || ''} onChange={e => onChange(e.target.value)} disabled={loading}>
      <option value="">
        {loading ? 'Caricamento…' : `Automatica${data.recommended ? ` (recommended ${data.recommended})` : ''}`}
      </option>
      {data.versions.map(v => (
        <option key={v} value={v}>
          {v}{v === data.recommended ? ' — recommended' : v === data.latest ? ' — latest' : ''}
        </option>
      ))}
      {value && !data.versions.includes(value) && <option value={value}>{value}</option>}
    </select>
  );
}
