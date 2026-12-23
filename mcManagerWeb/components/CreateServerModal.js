import { useState, useCallback, useRef, useEffect } from 'react';
import { useConfig } from '../lib/config-context';
import ForgeVersionSelect from './ForgeVersionSelect';
import { normalizeSubdomain } from '../lib/utils';
import { RAM_OPTIONS } from '../lib/constants';
import { Plus, Trash2, Globe, Wifi, Search, Package, X } from 'lucide-react';

function CreateServerModal({ onClose, onCreate }) {
  const { mcDomain, baseDomain } = useConfig();
  const mouseDownOnOverlay = useRef(false);

  const [formData, setFormData] = useState({
    name: '',
    subdomain: '',
    serverType: 'paper',
    minecraftVersion: 'latest',
    forgeVersion: '',
    javaVersion: '21',
    maxRam: 2048,
    minRam: 1024,
    additionalServices: []
  });

  // Versioni Minecraft disponibili
  const [mcVersions, setMcVersions] = useState([]);
  useEffect(() => {
    fetch('/api/minecraft/versions')
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (data) setMcVersions(data.versions); })
      .catch(() => {});
  }, []);

  // Info rilevate automaticamente dalla versione del modpack selezionata
  const [detectedInfo, setDetectedInfo] = useState(null);

  // Modpack state
  const [isModpackMode, setIsModpackMode] = useState(false);
  const [modpackSearch, setModpackSearch] = useState('');
  const [modpackSource, setModpackSource] = useState('modrinth');
  const [modpackResults, setModpackResults] = useState([]);
  const [modpackLoading, setModpackLoading] = useState(false);
  const [selectedModpack, setSelectedModpack] = useState(null);
  const [modpackVersions, setModpackVersions] = useState([]);
  const [modpackVersionsLoading, setModpackVersionsLoading] = useState(false);
  const [selectedModpackVersion, setSelectedModpackVersion] = useState(null); // intero oggetto versione

  // Template servizi comuni (per quick add)
  const serviceTemplates = [
    { subdomain: 'dynmap', port: 8123, description: 'Dynmap web map', enableSsl: true },
    { subdomain: 'bluemap', port: 8100, description: 'BlueMap 3D map', enableSsl: true },
    { subdomain: 'map', port: 8080, description: 'SquareMap', enableSsl: true },
    { subdomain: 'plan', port: 8804, description: 'Plan analytics', enableSsl: true },
    { subdomain: '', port: 24454, description: 'Voice Chat (UDP)', enableSsl: false },
    { subdomain: '', port: 19132, description: 'Geyser (Bedrock)', enableSsl: false },
  ];

  // Tipi di server Minecraft disponibili
  const serverTypes = [
    { id: 'vanilla', name: 'Vanilla', desc: 'Server ufficiale Mojang' },
    { id: 'paper', name: 'Paper', desc: 'Ottimizzato per performance' },
    { id: 'spigot', name: 'Spigot', desc: 'Supporto plugin Bukkit' },
    { id: 'fabric', name: 'Fabric', desc: 'Moderno, leggero, moddabile' },
    { id: 'forge', name: 'Forge', desc: 'Supporto mod più diffuso' },
    { id: 'neoforge', name: 'NeoForge', desc: 'Fork moderno di Forge' },
    { id: 'purpur', name: 'Purpur', desc: 'Fork di Paper con più features' },
    { id: 'velocity', name: 'Velocity', desc: 'Proxy moderno' },
    { id: 'waterfall', name: 'Waterfall', desc: 'Fork di BungeeCord' },
  ];

  // Versioni Java disponibili
  const javaVersions = [
    { id: '8', name: 'Java 8', desc: 'Per Minecraft 1.12 e precedenti' },
    { id: '11', name: 'Java 11', desc: 'Per Minecraft 1.13-1.16' },
    { id: '17', name: 'Java 17', desc: 'Per Minecraft 1.17-1.19' },
    { id: '21', name: 'Java 21', desc: 'Per Minecraft 1.20+' },
    { id: '25', name: 'Java 25', desc: 'Per Minecraft 1.21+ (ultima LTS)' },
  ];

  // Auto-genera subdomain quando cambia il nome
  const handleNameChange = (e) => {
    const newName = e.target.value;
    const generatedSubdomain = normalizeSubdomain(newName);
    setFormData({
      ...formData,
      name: newName,
      subdomain: generatedSubdomain
    });
  };

  // Modpack search
  const searchModpacks = useCallback(async () => {
    if (!modpackSearch.trim()) return;
    setModpackLoading(true);
    try {
      const params = new URLSearchParams({
        q: modpackSearch,
        source: modpackSource,
        projectType: 'modpack',
        limit: '20'
      });
      const res = await fetch(`/api/mods/search?${params}`);
      if (res.ok) {
        const data = await res.json();
        setModpackResults(data.mods || []);
      }
    } catch (error) {
      console.error('Modpack search error:', error);
    } finally {
      setModpackLoading(false);
    }
  }, [modpackSearch, modpackSource]);

  const handleModpackSearchKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      searchModpacks();
    }
  };

  // Estrae la versione Minecraft "pulita" da un elenco di gameVersions
  // (su CurseForge l'array contiene anche il nome del loader, es. "Forge", "Client")
  const extractMinecraftVersion = (gameVersions) => {
    if (!gameVersions || gameVersions.length === 0) return null;
    return gameVersions.find(v => /^\d+\.\d+(\.\d+)?$/.test(v)) || null;
  };

  // Mappa il loader del modpack al tipo di server supportato da itzg/minecraft-server
  const LOADER_TO_SERVER_TYPE = { forge: 'forge', neoforge: 'neoforge', fabric: 'fabric', quilt: 'fabric' };
  const extractServerType = (loaders) => {
    if (!loaders || loaders.length === 0) return null;
    for (const loader of loaders) {
      const mapped = LOADER_TO_SERVER_TYPE[String(loader).toLowerCase()];
      if (mapped) return mapped;
    }
    return null;
  };

  // Versione Java consigliata in base alla versione Minecraft (stesse soglie mostrate nel selettore Java qui sotto)
  const recommendedJavaVersion = (mcVersion) => {
    if (!mcVersion) return null;
    const parts = mcVersion.split('.').map(n => parseInt(n, 10));
    if (parts[0] !== 1 || Number.isNaN(parts[1])) return null;
    const minor = parts[1];
    if (minor <= 12) return '8';
    if (minor <= 16) return '11';
    if (minor <= 19) return '17';
    return '21';
  };

  // Stima la RAM in base alla dimensione del file del modpack: Modrinth/CurseForge non
  // espongono una "RAM consigliata" ufficiale, quindi è solo un'euristica sulla dimensione.
  const estimateRamFromFileSize = (bytes) => {
    if (!bytes) return null;
    const mb = bytes / (1024 * 1024);
    if (mb < 60) return { minRam: 2048, maxRam: 4096 };
    if (mb < 150) return { minRam: 3072, maxRam: 6144 };
    if (mb < 300) return { minRam: 4096, maxRam: 8192 };
    if (mb < 500) return { minRam: 6144, maxRam: 10240 };
    return { minRam: 8192, maxRam: 12288 };
  };

  // Quando cambia la versione del modpack selezionata (o arrivano le versioni disponibili),
  // rileva automaticamente versione MC, tipo server, versione Java e stima la RAM
  useEffect(() => {
    if (!isModpackMode) return;
    const versionInfo = selectedModpackVersion || modpackVersions[0];
    if (!versionInfo) { setDetectedInfo(null); return; }

    const mcVersion = extractMinecraftVersion(versionInfo.gameVersions);
    const serverType = extractServerType(versionInfo.loaders);
    const javaVersion = recommendedJavaVersion(mcVersion);
    const ramEstimate = estimateRamFromFileSize(versionInfo.fileSize);

    setFormData(prev => ({
      ...prev,
      ...(mcVersion ? { minecraftVersion: mcVersion } : {}),
      ...(serverType ? { serverType } : {}),
      ...(javaVersion ? { javaVersion } : {}),
      ...(ramEstimate || {})
    }));
    setDetectedInfo({ mcVersion, serverType, javaVersion, ramEstimate, fileSize: versionInfo.fileSize });
  }, [selectedModpackVersion, modpackVersions, isModpackMode]);

  const selectModpack = async (modpack) => {
    setSelectedModpack(modpack);
    setSelectedModpackVersion(null);
    setModpackVersions([]);
    setModpackResults([]);
    setModpackSearch('');

    setModpackVersionsLoading(true);
    try {
      const params = new URLSearchParams({ source: modpack.source, projectId: modpack.id });
      const res = await fetch(`/api/mods/versions?${params}`);
      if (res.ok) {
        const data = await res.json();
        setModpackVersions(data.versions || []);
      }
    } catch (error) {
      console.error('Modpack versions error:', error);
    } finally {
      setModpackVersionsLoading(false);
    }
  };

  // Aggiungi servizio vuoto
  const addService = () => {
    setFormData({
      ...formData,
      additionalServices: [
        ...formData.additionalServices,
        { subdomain: '', port: '', description: '', enabled: true, enableSsl: false }
      ]
    });
  };

  // Aggiungi da template
  const addFromTemplate = (template) => {
    setFormData({
      ...formData,
      additionalServices: [
        ...formData.additionalServices,
        { ...template, enabled: true }
      ]
    });
  };

  // Rimuovi servizio
  const removeService = (index) => {
    const newServices = formData.additionalServices.filter((_, i) => i !== index);
    setFormData({
      ...formData,
      additionalServices: newServices
    });
  };

  // Aggiorna servizio
  const updateService = (index, field, value) => {
    const newServices = [...formData.additionalServices];
    newServices[index] = { ...newServices[index], [field]: value };
    setFormData({
      ...formData,
      additionalServices: newServices
    });
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!formData.name.trim()) {
      alert('Inserisci un nome per il server');
      return;
    }
    if (!formData.subdomain.trim()) {
      alert('Inserisci un sottodominio per il server');
      return;
    }
    if (isModpackMode && !selectedModpack) {
      alert('Seleziona un modpack');
      return;
    }

    // Converti additionalServices in additionalPorts per il backend
    const additionalPorts = {};
    formData.additionalServices.forEach((service, index) => {
      if (service.enabled && service.port) {
        const serviceKey = service.subdomain || `service${index}`;
        additionalPorts[serviceKey] = {
          port: parseInt(service.port),
          subdomain: service.subdomain || null,
          description: service.description || '',
          enableSsl: service.enableSsl || false
        };
      }
    });

    const serverData = {
      ...formData,
      additionalPorts,
      additionalServices: undefined,
      ...(isModpackMode && selectedModpack ? {
        modpack: {
          source: selectedModpack.source,
          slug: selectedModpack.slug,
          name: selectedModpack.name,
          projectId: selectedModpack.id,
          ...(selectedModpackVersion ? {
            versionId: selectedModpackVersion.id,
            versionNumber: selectedModpackVersion.versionNumber || selectedModpackVersion.name,
            versionDownloadUrl: selectedModpackVersion.downloadUrl || null,
            serverPackFileId: selectedModpackVersion.serverPackFileId || null
          } : {})
        }
      } : {})
    };

    onCreate(serverData);
  };

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => { mouseDownOnOverlay.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (mouseDownOnOverlay.current && e.target === e.currentTarget) onClose(); }}
    >
      <div className="modal-content" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Crea Nuovo Server</h2>
          <button className="close-btn" onClick={onClose}>×</button>
        </div>

        <form onSubmit={handleSubmit}>
          {/* Mode Toggle */}
          <div className="form-group">
            <div className="mode-toggle">
              <button
                type="button"
                className={`mode-toggle-btn ${!isModpackMode ? 'active' : ''}`}
                onClick={() => { setIsModpackMode(false); setSelectedModpack(null); }}
              >
                Server Normale
              </button>
              <button
                type="button"
                className={`mode-toggle-btn ${isModpackMode ? 'active' : ''}`}
                onClick={() => setIsModpackMode(true)}
              >
                <Package size={14} />
                Da Modpack
              </button>
            </div>
          </div>

          <div className="form-group">
            <label>Nome Server *</label>
            <input
              type="text"
              value={formData.name}
              onChange={handleNameChange}
              placeholder="Il mio server Minecraft"
              required
            />
          </div>

          <div className="form-group">
            <label>Sottodominio *</label>
            <input
              type="text"
              value={formData.subdomain}
              onChange={e => setFormData({...formData, subdomain: normalizeSubdomain(e.target.value)})}
              placeholder="es: survival, creative, minigames"
              required
            />
            <small>
              Il server sarà raggiungibile su <strong>{formData.subdomain || 'sottodominio'}.{mcDomain}</strong>
            </small>
          </div>

          {/* Modpack Search Section */}
          {isModpackMode ? (
            <div className="form-group">
              <label>Modpack *</label>
              {selectedModpack ? (
                <div className="modpack-selected">
                  {selectedModpack.icon && (
                    <img src={selectedModpack.icon} alt="" className="modpack-selected-icon" />
                  )}
                  <div className="modpack-selected-info">
                    <strong>{selectedModpack.name}</strong>
                    <span className="modpack-selected-source">{selectedModpack.source}</span>
                  </div>
                  <button
                    type="button"
                    className="modpack-remove-btn"
                    onClick={() => { setSelectedModpack(null); setSelectedModpackVersion(null); setModpackVersions([]); }}
                  >
                    <X size={16} />
                  </button>
                  <div style={{ width: '100%', marginTop: '8px' }}>
                    {modpackVersionsLoading ? (
                      <div style={{ fontSize: '13px', opacity: 0.6 }}>Caricamento versioni...</div>
                    ) : (
                      <>
                        <select
                          value={selectedModpackVersion?.id || ''}
                          onChange={e => {
                            const v = modpackVersions.find(v => v.id === e.target.value) || null;
                            setSelectedModpackVersion(v);
                          }}
                          style={{ width: '100%' }}
                        >
                          <option value="">Ultima versione disponibile</option>
                          {modpackVersions.map(v => (
                            <option key={v.id} value={v.id}>
                              {v.versionNumber || v.name}
                              {v.gameVersions?.length ? ` — MC ${v.gameVersions[0]}` : ''}
                              {v.source === 'curseforge' && v.serverPackFileId ? ' [Server Pack]' : ''}
                            </option>
                          ))}
                        </select>
                        {selectedModpackVersion?.source === 'curseforge' && (
                          <div style={{ fontSize: '12px', marginTop: '5px', opacity: 0.8 }}>
                            {selectedModpackVersion.serverPackFileId
                              ? '✓ Server Pack disponibile — installabile dalla tab Mod dopo la creazione'
                              : '⚠ Nessun Server Pack — alcune mod client verranno escluse automaticamente'}
                          </div>
                        )}
                        {detectedInfo && (
                          <div className="modpack-detected-info">
                            {detectedInfo.mcVersion && <span>MC <strong>{detectedInfo.mcVersion}</strong></span>}
                            {detectedInfo.serverType && (
                              <span> • Loader <strong>{serverTypes.find(t => t.id === detectedInfo.serverType)?.name || detectedInfo.serverType}</strong></span>
                            )}
                            {detectedInfo.javaVersion && <span> • Java <strong>{detectedInfo.javaVersion}</strong> consigliato</span>}
                            {detectedInfo.ramEstimate && (
                              <span> • RAM stimata dalla dimensione del pack: <strong>{detectedInfo.ramEstimate.minRam / 1024}-{detectedInfo.ramEstimate.maxRam / 1024} GB</strong></span>
                            )}
                            {!detectedInfo.mcVersion && !detectedInfo.serverType && (
                              <span>Nessuna informazione rilevabile da questa versione — controlla i campi Java/RAM qui sotto</span>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <div className="modpack-search-row">
                    <select
                      value={modpackSource}
                      onChange={e => setModpackSource(e.target.value)}
                      className="modpack-source-select"
                    >
                      <option value="modrinth">Modrinth</option>
                      <option value="curseforge">CurseForge</option>
                      <option value="both">Entrambi</option>
                    </select>
                    <input
                      type="text"
                      value={modpackSearch}
                      onChange={e => setModpackSearch(e.target.value)}
                      onKeyDown={handleModpackSearchKeyDown}
                      placeholder="Cerca modpack..."
                      className="modpack-search-input"
                    />
                    <button
                      type="button"
                      onClick={searchModpacks}
                      className="btn btn-secondary modpack-search-btn"
                      disabled={modpackLoading}
                    >
                      <Search size={16} />
                    </button>
                  </div>
                  {modpackLoading && <div className="modpack-loading">Ricerca in corso...</div>}
                  {modpackResults.length > 0 && (
                    <div className="modpack-results">
                      {modpackResults.map(mp => (
                        <div
                          key={`${mp.source}-${mp.id}`}
                          className="modpack-result-item"
                          onClick={() => selectModpack(mp)}
                        >
                          {mp.icon && <img src={mp.icon} alt="" className="modpack-result-icon" />}
                          <div className="modpack-result-info">
                            <div className="modpack-result-name">{mp.name}</div>
                            <div className="modpack-result-meta">
                              <span className={`modpack-source-badge ${mp.source}`}>{mp.source}</span>
                              <span>{mp.author}</span>
                              <span>{mp.downloads?.toLocaleString()} downloads</span>
                            </div>
                            <div className="modpack-result-desc">{mp.description}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
              {(modpackSource === 'curseforge' || (modpackSource === 'both' && selectedModpack?.source === 'curseforge')) && (
                <div style={{ marginTop: '8px', padding: '8px 10px', background: 'rgba(255,180,0,0.1)', border: '1px solid rgba(255,180,0,0.4)', borderRadius: '6px', fontSize: '12px', lineHeight: '1.5' }}>
                  ⚠️ <strong>CurseForge:</strong> alcuni modpack disabilitano la distribuzione automatica via API. Se il server non si avvia con l'errore <em>"not allowed for project distribution"</em>, cerca lo stesso modpack su <strong>Modrinth</strong> — di solito è disponibile e non ha questa restrizione.
                </div>
              )}
              <small>Il tipo di server e le mod verranno configurati automaticamente dal modpack</small>
            </div>
          ) : (
            <>
              <div className="form-group">
                <label>Tipo Server *</label>
                <select
                  value={formData.serverType}
                  onChange={e => setFormData({...formData, serverType: e.target.value})}
                  required
                >
                  {serverTypes.map(type => (
                    <option key={type.id} value={type.id}>
                      {type.name} - {type.desc}
                    </option>
                  ))}
                </select>
                <small>Il JAR verrà scaricato automaticamente da itzg/minecraft-server</small>
              </div>

              <div className="form-group">
                <label>Versione Minecraft</label>
                <select
                  value={formData.minecraftVersion}
                  onChange={e => setFormData({...formData, minecraftVersion: e.target.value})}
                >
                  <option value="latest">latest (ultima stabile)</option>
                  {mcVersions.map(v => (
                    <option key={v} value={v}>{v}</option>
                  ))}
                </select>
              </div>

              {formData.serverType === 'forge' && (
                <div className="form-group">
                  <label>Versione Forge</label>
                  <ForgeVersionSelect
                    minecraftVersion={formData.minecraftVersion}
                    value={formData.forgeVersion}
                    onChange={v => setFormData({...formData, forgeVersion: v})}
                  />
                </div>
              )}
            </>
          )}

          <div className="form-group">
            <label>Versione Java *</label>
            <select
              value={formData.javaVersion}
              onChange={e => setFormData({...formData, javaVersion: e.target.value})}
              required
            >
              {javaVersions.map(java => (
                <option key={java.id} value={java.id}>
                  {java.name} - {java.desc}
                </option>
              ))}
            </select>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label>RAM Min</label>
              <select
                value={formData.minRam}
                onChange={e => setFormData({...formData, minRam: parseInt(e.target.value)})}
              >
                {RAM_OPTIONS.map(mb => (
                  <option key={mb} value={mb}>{mb >= 1024 ? `${mb / 1024} GB` : `${mb} MB`}</option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label>RAM Max</label>
              <select
                value={formData.maxRam}
                onChange={e => setFormData({...formData, maxRam: parseInt(e.target.value)})}
              >
                {RAM_OPTIONS.map(mb => (
                  <option key={mb} value={mb}>{mb >= 1024 ? `${mb / 1024} GB` : `${mb} MB`}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="form-group">
            <label>Servizi Aggiuntivi (opzionali)</label>

            {formData.additionalServices.length > 0 && (
              <div className="services-editor-container">
                {formData.additionalServices.map((service, index) => (
                  <div key={index} className="service-editor-grid">
                    <input
                      type="checkbox"
                      checked={service.enabled}
                      onChange={(e) => updateService(index, 'enabled', e.target.checked)}
                      className="service-checkbox"
                    />
                    <input
                      type="text"
                      value={service.subdomain}
                      onChange={(e) => updateService(index, 'subdomain', e.target.value)}
                      placeholder="subdomain (opzionale)"
                      className="service-input"
                      disabled={!service.enabled}
                    />
                    <input
                      type="number"
                      value={service.port}
                      onChange={(e) => updateService(index, 'port', e.target.value)}
                      placeholder="Porta"
                      className="service-port-input"
                      disabled={!service.enabled}
                    />
                    <input
                      type="text"
                      value={service.description}
                      onChange={(e) => updateService(index, 'description', e.target.value)}
                      placeholder="Descrizione"
                      className="service-input"
                      disabled={!service.enabled}
                    />
                    <div className="service-ssl-container">
                      <input
                        type="checkbox"
                        checked={service.enableSsl || false}
                        onChange={(e) => updateService(index, 'enableSsl', e.target.checked)}
                        disabled={!service.enabled || !service.subdomain}
                        className="service-checkbox"
                        title="Abilita SSL/HTTPS"
                      />
                      <span className="service-ssl-label">SSL</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeService(index)}
                      className="service-delete-btn"
                    >
                      <Trash2 size={14} />
                    </button>
                    {service.enabled && baseDomain && (
                      <div className="service-url-preview">
                        {service.subdomain ? (
                          <>
                            <Globe size={12} />
                            {service.enableSsl
                              ? `https://${service.subdomain}-${formData.subdomain || 'server'}.${baseDomain}`
                              : `http://${service.subdomain}-${formData.subdomain || 'server'}.${baseDomain}`
                            }
                          </>
                        ) : (
                          <>
                            <Wifi size={12} />
                            {`${baseDomain}:${service.port}`}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="service-actions-container">
              <button
                type="button"
                onClick={addService}
                className="btn btn-secondary service-add-btn"
              >
                <Plus size={16} />
                Aggiungi Servizio Custom
              </button>

              <select
                onChange={(e) => {
                  if (e.target.value) {
                    const template = serviceTemplates[parseInt(e.target.value)];
                    addFromTemplate(template);
                    e.target.value = '';
                  }
                }}
                className="service-template-dropdown"
              >
                <option value="">Quick Add...</option>
                {serviceTemplates.map((template, i) => (
                  <option key={i} value={i}>
                    {template.description} ({template.subdomain || 'UDP'} : {template.port})
                  </option>
                ))}
              </select>
            </div>

            <small className="service-help-text">
              • <strong>Subdomain</strong>: lascia vuoto per porte UDP (Voice Chat, Geyser)<br />
              • <strong>Porta</strong>: porta interna del container<br />
              • Dovrai installare manualmente i plugin/mod richiesti
            </small>
          </div>

          <div className="modal-actions">
            <button type="submit" className="btn btn-primary">
              {isModpackMode ? 'Crea Server da Modpack' : 'Crea Server'}
            </button>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Annulla
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default CreateServerModal;
