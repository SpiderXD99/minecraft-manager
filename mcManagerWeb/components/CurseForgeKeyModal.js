import { useState, useEffect, useRef } from 'react';

function CurseForgeKeyModal({ onClose }) {
  const [configured, setConfigured] = useState(null);
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const mouseDownOnOverlay = useRef(false);

  useEffect(() => {
    fetch('/api/mods/key')
      .then(res => res.json())
      .then(data => setConfigured(!!data.configured))
      .catch(() => setConfigured(false));
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const res = await fetch('/api/mods/key', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Salvataggio fallito');
      setConfigured(true);
      setSaved(true);
      setApiKey('');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => { mouseDownOnOverlay.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (mouseDownOnOverlay.current && e.target === e.currentTarget) onClose(); }}
    >
      <div className="modal-content" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Chiave API CurseForge</h2>
          <button className="close-btn" onClick={onClose}>×</button>
        </div>

        <p className="cf-key-status">
          {configured === null && 'Verifica in corso…'}
          {configured === true && '✅ Chiave configurata'}
          {configured === false && '⚠️ Nessuna chiave configurata'}
        </p>

        <form onSubmit={handleSubmit} autoComplete="off">
          <div className="form-group">
            <label htmlFor="cf-api-key">Nuova chiave</label>
            <input
              id="cf-api-key"
              type="password"
              value={apiKey}
              onChange={e => setApiKey(e.target.value)}
              placeholder="Incolla la chiave da console.curseforge.com"
              autoComplete="new-password"
              spellCheck={false}
            />
          </div>

          {error && <div className="cf-key-error">{error}</div>}
          {saved && !error && <div className="cf-key-success">Chiave salvata e verificata</div>}

          <div className="modal-actions">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Chiudi
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving || !apiKey.trim()}>
              {saving ? 'Verifica…' : 'Salva'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default CurseForgeKeyModal;
