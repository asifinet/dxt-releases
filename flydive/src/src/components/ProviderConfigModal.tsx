/**
 * flyDive widget — Provider Config modal.
 *
 * Full provider configuration surface:
 *   - Browse the whole provider catalogue (same list as dxtcli)
 *   - Override each provider's base URL and model list
 *   - Pick the active provider + LLM/TTS/STT models + single-model mode
 *   - Enter API keys — these are written to the OS-level vault, never to the
 *     provider-config file
 *
 * Everything except API keys is persisted through the provider-config store
 * (see ../providerConfig.ts). API keys go through the vault commands.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { WIDGET_PROVIDERS } from "../providers";
import { useWidgetTheme, WIDGET_FONT_FAMILY } from "../widgetTheme";
import {
  loadProviderConfig,
  saveProviderConfig,
  setProviderApiKey,
  deleteProviderApiKey,
  listProviderApiKeys,
  fetchProviderModels,
  type ProviderEntry,
  type ProviderConfig,
} from "../providerConfig";

interface Props {
  /** Provider to focus when the modal opens (e.g. the one selected in Settings).
   *  Falls back to the saved active provider, then the first catalogue entry. */
  initialProviderId?: string;
  onClose: () => void;
  /** Called after a successful save so the parent can refresh its provider
   *  list / model dropdowns and persist the new active provider. */
  onSaved?: () => void;
}

/** Merge saved entries over the catalogue defaults (baseUrl + models).
 *  Custom providers (saved but not in the catalogue) are preserved;
 *  providers listed in `removedProviders` are hidden. */
function buildEntries(saved: ProviderConfig | null): ProviderEntry[] {
  const savedById = new Map((saved?.providers ?? []).map((p) => [p.id, p]));
  const removed = new Set(saved?.removedProviders ?? []);
  const catalogIds = new Set(WIDGET_PROVIDERS.map((p) => p.id));
  const fromCatalog: ProviderEntry[] = WIDGET_PROVIDERS.filter((p) => !removed.has(p.id)).map(
    (p) => {
      const s = savedById.get(p.id);
      return {
        id: p.id,
        label: p.label,
        baseUrl: s?.baseUrl ?? p.baseUrl,
        models: s?.models && s.models.length > 0 ? s.models : [...p.models],
        active: s?.active ?? false,
      };
    },
  );
  const custom: ProviderEntry[] = (saved?.providers ?? [])
    .filter((p) => !catalogIds.has(p.id) && !removed.has(p.id))
    .map((p) => ({ ...p, models: [...(p.models ?? [])] }));
  return [...fromCatalog, ...custom];
}

export default function ProviderConfigModal({ initialProviderId, onClose, onSaved }: Props) {
  const theme = useWidgetTheme();
  // Full last-loaded config — saves MERGE into it so fields this modal does
  // not edit (micSource, URIs, orbGif, voice-clone, devices, …) are never
  // wiped by a provider-only save.
  const savedRef = useRef<ProviderConfig | null>(null);
  const [entries, setEntries] = useState<ProviderEntry[]>(() => buildEntries(null));
  const [selectedId, setSelectedId] = useState<string>(
    initialProviderId || WIDGET_PROVIDERS[0]?.id || "",
  );
  const [query, setQuery] = useState("");
  const [activeProvider, setActiveProvider] = useState<string>(WIDGET_PROVIDERS[0]?.id ?? "");
  const [singleModel, setSingleModel] = useState(false);
  const [llmModel, setLlmModel] = useState("");
  const [ttsModel, setTtsModel] = useState("");
  const [sttModel, setSttModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [keyedProviders, setKeyedProviders] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Model auto-discovery state (replaces the manual model-name field).
  const [discovering, setDiscovering] = useState(false);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  // CRUD state: catalogue providers removed by the user + add-provider form.
  const [removedIds, setRemovedIds] = useState<Set<string>>(new Set());
  const [showAddForm, setShowAddForm] = useState(false);
  const [newProvider, setNewProvider] = useState({ id: "", label: "", baseUrl: "" });

  // Load persisted config + vault key list on mount.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const saved = await loadProviderConfig();
      if (cancelled) return;
      savedRef.current = saved;
      const merged = buildEntries(saved);
      setEntries(merged);
      setRemovedIds(new Set(saved?.removedProviders ?? []));
      if (saved) {
        setActiveProvider(saved.activeProvider || merged[0]?.id || "");
        setSingleModel(saved.singleModel);
        setLlmModel(saved.llmModel);
        setTtsModel(saved.ttsModel);
        setSttModel(saved.sttModel);
        // Focus the provider passed in (from Settings); otherwise the saved active one.
        setSelectedId(initialProviderId || saved.activeProvider || merged[0]?.id || "");
      }
      const keys = await listProviderApiKeys();
      if (!cancelled) setKeyedProviders(new Set(keys));
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const selected = entries.find((e) => e.id === selectedId) ?? entries[0];
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) => e.label.toLowerCase().includes(q) || e.id.toLowerCase().includes(q),
    );
  }, [entries, query]);

  // Explicit search action (Search button / Enter key): apply the current
  // query, select the best match, and report the result so the user always
  // gets visible feedback that the search did something.
  const applySearch = () => {
    const q = query.trim().toLowerCase();
    if (!q) {
      setStatus("Type a provider name first, then press Search.");
      return;
    }
    const exact = entries.find(
      (e) => e.id.toLowerCase() === q || e.label.toLowerCase() === q,
    );
    const match = exact ?? filtered[0];
    if (!match) {
      setStatus(`No providers match "${query.trim()}".`);
      return;
    }
    handleSelectProvider(match.id);
    setStatus(`Found ${filtered.length} match${filtered.length === 1 ? "" : "es"} — editing "${match.label}".`);
  };

  const catalogIds = useMemo(() => new Set(WIDGET_PROVIDERS.map((p) => p.id)), []);

  const updateSelected = (patch: Partial<ProviderEntry>) => {
    setEntries((prev) =>
      prev.map((e) => (e.id === selectedId ? { ...e, ...patch } : e)),
    );
  };

  // ── Model auto-discovery ─────────────────────────────────────
  // Fetch the live model list from a provider's OpenAI-compatible /models
  // endpoint and store it on the provider entry. This replaces the old manual
  // "Models (comma-separated)" field — model names are never typed by hand;
  // they are discovered automatically from the provider (same as dxtcli).
  const runDiscover = async (providerId: string) => {
    const entry = entries.find((e) => e.id === providerId);
    if (!entry) return;
    const base = entry.baseUrl.trim();
    if (!base) {
      setDiscoverError("Set a Base URL for this provider first.");
      return;
    }
    setDiscovering(true);
    setDiscoverError(null);
    try {
      const models = await fetchProviderModels(base, providerId);
      setEntries((prev) =>
        prev.map((e) => (e.id === providerId ? { ...e, models } : e)),
      );
      setStatus(
        `Discovered ${models.length} model${models.length === 1 ? "" : "s"} for ${entry.label}.`,
      );
    } catch (err) {
      setDiscoverError(err instanceof Error ? err.message : String(err));
    } finally {
      setDiscovering(false);
    }
  };

  // Select a provider and auto-discover its models when it has a base URL but
  // no models yet — mirrors dxtcli's automatic provider/model fetching, so the
  // user never has to type model names by hand.
  const handleSelectProvider = (id: string) => {
    setSelectedId(id);
    const entry = entries.find((e) => e.id === id);
    if (entry && entry.baseUrl.trim() && entry.models.length === 0 && !discovering) {
      runDiscover(id);
    }
  };

  // ── CRUD: add a custom provider ──────────────────────────────
  const handleAddProvider = () => {
    const id = newProvider.id.trim().toLowerCase().replace(/\s+/g, "-");
    const label = newProvider.label.trim();
    if (!id || !label) {
      setStatus("Provider id and label are required.");
      return;
    }
    if (entries.some((e) => e.id === id)) {
      setStatus(`A provider with id "${id}" already exists.`);
      return;
    }
    const entry: ProviderEntry = {
      id,
      label,
      baseUrl: newProvider.baseUrl.trim(),
      // Models are NOT typed by hand — they are auto-discovered from the
      // provider's /models endpoint (press ↻ Discover after adding).
      models: [],
      active: false,
    };
    setEntries((prev) => [...prev, entry]);
    setRemovedIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setSelectedId(id);
    setNewProvider({ id: "", label: "", baseUrl: "" });
    setShowAddForm(false);
    setStatus(`Added "${label}". Press ↻ Discover to fetch its models, then Save Configuration.`);
  };

  // ── CRUD: delete a provider (local + vault key) ──────────────
  const handleDeleteProvider = async () => {
    if (!selected) return;
    const id = selected.id;
    const label = selected.label;
    setEntries((prev) => prev.filter((e) => e.id !== id));
    setRemovedIds((prev) => new Set(prev).add(id));
    if (activeProvider === id) setActiveProvider("");
    if (selectedId === id) setSelectedId("");
    try {
      await deleteProviderApiKey(id);
      setKeyedProviders((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    } catch {
      // Vault key may never have existed — not fatal.
    }
    setStatus(`Removed "${label}". Press Save Configuration to persist it.`);
  };

  const handleSave = async () => {
    setSaving(true);
    setStatus(null);
    try {
      // 1) API key → OS-level vault (never in the config file).
      if (apiKey.trim()) {
        await setProviderApiKey(selectedId, apiKey.trim());
        setKeyedProviders((prev) => new Set(prev).add(selectedId));
        setApiKey("");
      }

      // 2) Everything else → provider-config store. MERGE into the full
      // last-loaded config so fields this modal does not edit survive the
      // save (a provider-only save must never wipe micSource / URIs / orbGif
      // / voice-clone / device ids).
      const config: ProviderConfig = {
        ...(savedRef.current ?? {}),
        providers: entries.map((e) => ({ ...e, active: e.id === activeProvider })),
        activeProvider,
        singleModel,
        llmModel,
        ttsModel: singleModel ? llmModel : ttsModel,
        sttModel: singleModel ? llmModel : sttModel,
        removedProviders: [...removedIds],
      };
      // Versioned, verified save: the store sanitises + re-validates the
      // config and reports what it repaired or rejected.
      const result = await saveProviderConfig(config);
      if (!result.ok) {
        setStatus(`Save failed: ${result.error}`);
        return;
      }
      savedRef.current = result.config ?? config;
      const repairedNote = result.repaired.length
        ? ` Auto-repaired: ${result.repaired.join(" ")}`
        : "";
      setStatus(`Saved. API keys are stored in the OS vault.${repairedNote}`);
      // Let the parent refresh its provider list / model dropdowns and
      // persist the new active provider, then return to the widget.
      onSaved?.();
      onClose();
    } catch (err) {
      setStatus(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleClearKey = async () => {
    try {
      await deleteProviderApiKey(selectedId);
      setKeyedProviders((prev) => {
        const next = new Set(prev);
        next.delete(selectedId);
        return next;
      });
      setStatus(`API key cleared for ${selected?.label ?? selectedId}.`);
    } catch (err) {
      setStatus(`Failed to clear key: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const inputStyle: React.CSSProperties = {
    width: "100%",
    background: theme.inputBg,
    color: theme.text,
    border: `1px solid ${theme.inputBorder}`,
    borderRadius: 8,
    padding: "8px 10px",
    fontSize: 14,
    outline: "none",
    boxSizing: "border-box",
    fontFamily: WIDGET_FONT_FAMILY,
  };
  const labelStyle: React.CSSProperties = {
    display: "block",
    fontSize: 13,
    color: theme.textDim,
    marginBottom: 4,
    fontFamily: WIDGET_FONT_FAMILY,
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "transparent",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 10001,
      }}
      onClick={onClose}
    >
      <div
        className="fd-selectable"
        onClick={(e) => e.stopPropagation()}
        style={{
          // Opaque card (white in light scheme, dark in dark scheme) so the
          // dialog is always readable. Colours follow the OS light/dark scheme.
          background: theme.cardBg,
          backdropFilter: "blur(14px)",
          WebkitBackdropFilter: "blur(14px)",
          border: `1px solid ${theme.cardBorder}`,
          borderRadius: 16,
          padding: 18,
          width: 420,
          maxHeight: 560,
          overflow: "auto",
          color: theme.text,
          fontFamily: WIDGET_FONT_FAMILY,
          display: "flex",
          flexDirection: "column",
          gap: 12,
          boxShadow: theme.dark
            ? "0 12px 40px rgba(0,0,0,0.45)"
            : "0 12px 40px rgba(0,0,0,0.18)",
        }}
      >
        {/* Header */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ fontSize: 17, fontWeight: 700, color: theme.text }}>
            Provider Configuration
          </div>
          <button
            onClick={onClose}
            title="Close"
            style={{
              background: "transparent",
              border: "none",
              color: theme.textDim,
              cursor: "pointer",
              fontSize: 20,
              lineHeight: 1,
            }}
          >
            ×
          </button>
        </div>

        {/* Instructions */}
        <div
          style={{
            fontSize: 12,
            color: theme.textDim,
            lineHeight: 1.5,
            padding: 8,
            background: theme.chipBg,
            borderRadius: 8,
            border: `1px solid ${theme.inputBorder}`,
          }}
        >
          💡 <strong>How to edit:</strong> Type a provider name in the search box
          ("Search providers…") — the list filters as you type — then press
          <strong> 🔍 Search</strong> (or Enter) to jump to the best match, or click
          any result in the list. Its settings (Base URL, API key, models) open in
          the panel below. Click "+ Add" to create a new custom provider.
        </div>

        {/* Provider search + add button */}
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <div style={{ flex: 1, position: "relative" }}>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // Enter = explicit search: select the best match immediately.
                if (e.key === "Enter") {
                  e.preventDefault();
                  applySearch();
                }
              }}
              placeholder="Search providers…"
              style={{ ...inputStyle, flex: 1, paddingRight: query ? 32 : 10 }}
            />
            {query && (
              <button
                onClick={() => setQuery("")}
                title="Clear search"
                style={{
                  position: "absolute",
                  right: 8,
                  top: "50%",
                  transform: "translateY(-50%)",
                  background: "transparent",
                  border: "none",
                  color: theme.textDim,
                  cursor: "pointer",
                  fontSize: 16,
                  padding: 0,
                  width: 20,
                  height: 20,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                ×
              </button>
            )}
          </div>
          <button
            onClick={applySearch}
            title="Search providers — selects the best match"
            style={{
              background: theme.accent,
              color: theme.accentText,
              border: "none",
              borderRadius: 8,
              padding: "0 12px",
              height: 36,
              fontSize: 13,
              fontWeight: 700,
              cursor: "pointer",
              whiteSpace: "nowrap",
              fontFamily: WIDGET_FONT_FAMILY,
            }}
          >
            🔍 Search
          </button>
          <button
            onClick={() => setShowAddForm((v) => !v)}
            title="Add a custom provider"
            style={{
              background: showAddForm ? theme.chipBg : theme.inputBg,
              color: theme.ok,
              border: `1px solid ${theme.inputBorder}`,
              borderRadius: 8,
              padding: "0 14px",
              fontSize: 14,
              fontWeight: 700,
              cursor: "pointer",
              whiteSpace: "nowrap",
              fontFamily: WIDGET_FONT_FAMILY,
              height: 36,
            }}
          >
            {showAddForm ? "×" : "+ Add"}
          </button>
        </div>

        {/* Add-provider form */}
        {showAddForm && (
          <div
            style={{
              border: `1px solid ${theme.inputBorder}`,
              borderRadius: 10,
              padding: 12,
              display: "flex",
              flexDirection: "column",
              gap: 8,
              background: theme.chipBg,
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 700, color: theme.text }}>New provider</div>
            <div style={{ display: "flex", gap: 6 }}>
              <input
                value={newProvider.id}
                onChange={(e) => setNewProvider((p) => ({ ...p, id: e.target.value }))}
                placeholder="id (e.g. my-llm)"
                style={{ ...inputStyle, flex: 1 }}
              />
              <input
                value={newProvider.label}
                onChange={(e) => setNewProvider((p) => ({ ...p, label: e.target.value }))}
                placeholder="Display name"
                style={{ ...inputStyle, flex: 1 }}
              />
            </div>
            <input
              value={newProvider.baseUrl}
              onChange={(e) => setNewProvider((p) => ({ ...p, baseUrl: e.target.value }))}
              placeholder="Base URL (e.g. https://api.example.com/v1)"
              style={inputStyle}
            />
            <div style={{ fontSize: 12, color: theme.textDim, lineHeight: 1.4 }}>
              Models are discovered automatically from the provider after you add it
              — press ↻ Discover on the provider to fetch them.
            </div>
            <button
              onClick={handleAddProvider}
              style={{
                background: theme.okBg,
                color: theme.ok,
                border: `1px solid ${theme.okBorder}`,
                borderRadius: 8,
                padding: "8px 14px",
                fontSize: 14,
                fontWeight: 700,
                cursor: "pointer",
                fontFamily: WIDGET_FONT_FAMILY,
              }}
            >
              Add provider
            </button>
          </div>
        )}
        {/* Provider list (filtered by search) */}
        <div
          style={{
            maxHeight: query ? 180 : 140,
            overflow: "auto",
            border: `1px solid ${theme.inputBorder}`,
            borderRadius: 8,
            background: theme.inputBg,
          }}
        >
          {query && (
            <div
              style={{
                padding: "6px 10px",
                fontSize: 11,
                color: theme.textDim,
                borderBottom: `1px solid ${theme.inputBorder}`,
                background: theme.chipBg,
              }}
            >
              {filtered.length} {filtered.length === 1 ? "result" : "results"} — click to edit
            </div>
          )}
          {filtered.map((e) => (
            <div
              key={e.id}
              onClick={() => handleSelectProvider(e.id)}
              style={{
                padding: "8px 10px",
                cursor: "pointer",
                fontSize: 12,
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                background:
                  e.id === selectedId ? theme.chipBg : "transparent",
                color: e.id === activeProvider ? theme.ok : theme.text,
                borderBottom: e.id !== selectedId ? `1px solid ${theme.inputBorder}` : "none",
                transition: "background 0.15s",
              }}
              onMouseEnter={(ev) => {
                if (e.id !== selectedId) {
                  ev.currentTarget.style.background = theme.chipBg;
                }
              }}
              onMouseLeave={(ev) => {
                if (e.id !== selectedId) {
                  ev.currentTarget.style.background = "transparent";
                }
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ fontWeight: e.id === selectedId ? 700 : 400 }}>
                  {e.label}
                </span>
                {e.id === activeProvider && (
                  <span
                    style={{
                      fontSize: 9,
                      background: theme.ok,
                      color: theme.cardBg,
                      padding: "2px 6px",
                      borderRadius: 4,
                      fontWeight: 700,
                    }}
                  >
                    ACTIVE
                  </span>
                )}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                {keyedProviders.has(e.id) && (
                  <span style={{ fontSize: 10, color: theme.accent }}>🔑</span>
                )}
                {e.id === selectedId && (
                  <span style={{ fontSize: 11, color: theme.textDim }}>editing…</span>
                )}
              </div>
            </div>
          ))}
          {filtered.length === 0 && (
            <div style={{ padding: 12, fontSize: 12, color: theme.textDim, textAlign: "center" }}>
              No providers match "{query}"
            </div>
          )}
        </div>

        {/* Selected provider details - EDIT PANEL */}
        {selected && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 10,
              border: `2px solid ${theme.accent}`,
              borderRadius: 10,
              padding: 12,
              background: theme.chipBg,
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                paddingBottom: 8,
                borderBottom: `1px solid ${theme.inputBorder}`,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: theme.text }}>
                  ✏️ Editing: {selected.label}
                </span>
                <span style={{ fontSize: 10, color: theme.textDim }}>({selected.id})</span>
                {!catalogIds.has(selected.id) && (
                  <span
                    style={{
                      fontSize: 9,
                      color: theme.ok,
                      border: `1px solid ${theme.okBorder}`,
                      borderRadius: 6,
                      padding: "1px 5px",
                    }}
                  >
                    custom
                  </span>
                )}
              </div>
              <button
                onClick={handleDeleteProvider}
                title="Delete this provider"
                style={{
                  background: "rgba(220,38,38,0.10)",
                  color: theme.err,
                  border: `1px solid ${theme.err}44`,
                  borderRadius: 8,
                  padding: "4px 12px",
                  fontSize: 11,
                  cursor: "pointer",
                  fontWeight: 600,
                }}
              >
                🗑️ Delete
              </button>
            </div>

            <div>
              <label style={labelStyle}>Base URL</label>
              <input
                value={selected.baseUrl}
                onChange={(e) => updateSelected({ baseUrl: e.target.value })}
                placeholder="https://api.example.com/v1"
                style={inputStyle}
              />
            </div>

            <div>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 4,
                }}
              >
                <label style={{ ...labelStyle, marginBottom: 0 }}>
                  Models (auto-discovered)
                </label>
                <button
                  onClick={() => runDiscover(selected.id)}
                  disabled={discovering}
                  title="Fetch models from the provider's /models endpoint"
                  style={{
                    background: theme.chipBg,
                    color: theme.ok,
                    border: `1px solid ${theme.inputBorder}`,
                    borderRadius: 8,
                    padding: "3px 10px",
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: discovering ? "default" : "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  {discovering ? "Discovering…" : "↻ Discover"}
                </button>
              </div>
              {selected.models.length > 0 ? (
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 4,
                    background: theme.inputBg,
                    border: `1px solid ${theme.inputBorder}`,
                    borderRadius: 8,
                    padding: 8,
                    maxHeight: 90,
                    overflow: "auto",
                  }}
                >
                  {selected.models.map((m) => (
                    <span
                      key={m}
                      style={{
                        fontSize: 10,
                        color: theme.text,
                        background: theme.chipBg,
                        border: `1px solid ${theme.inputBorder}`,
                        borderRadius: 6,
                        padding: "2px 7px",
                      }}
                    >
                      {m}
                    </span>
                  ))}
                </div>
              ) : (
                <div
                  style={{
                    fontSize: 11,
                    color: theme.textDim,
                    background: theme.inputBg,
                    border: `1px solid ${theme.inputBorder}`,
                    borderRadius: 8,
                    padding: "8px 10px",
                  }}
                >
                  No models yet — press ↻ Discover to fetch them from the provider.
                </div>
              )}
              {discoverError && (
                <div style={{ fontSize: 10, color: theme.err, marginTop: 3 }}>
                  {discoverError}
                </div>
              )}
            </div>

            <div>
              <label style={labelStyle}>
                API Key {keyedProviders.has(selected.id) ? "(stored in OS vault)" : "(not set)"}
              </label>
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={keyedProviders.has(selected.id) ? "•••••••• (replace)" : "sk-…"}
                  style={{ ...inputStyle, flex: 1 }}
                />
                {keyedProviders.has(selected.id) && (
                  <button
                    onClick={handleClearKey}
                    style={{
                      background: "rgba(220,38,38,0.10)",
                      color: theme.err,
                      border: `1px solid ${theme.err}44`,
                      borderRadius: 8,
                      padding: "0 10px",
                      fontSize: 11,
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
              <div style={{ fontSize: 10, color: theme.textDim, marginTop: 3 }}>
                Keys are encrypted in the OS-level vault — never written to the config file.
              </div>
            </div>
          </div>
        )}

        {/* Global settings */}
        <div style={{ borderTop: `1px solid ${theme.inputBorder}`, paddingTop: 10, display: "flex", flexDirection: "column", gap: 10 }}>
          <div>
            <label style={labelStyle}>Active provider</label>
            <select
              value={activeProvider}
              onChange={(e) => setActiveProvider(e.target.value)}
              style={inputStyle}
            >
              {entries.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.label}
                </option>
              ))}
            </select>
          </div>

          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, cursor: "pointer", color: theme.text }}>
            <input
              type="checkbox"
              checked={singleModel}
              onChange={(e) => setSingleModel(e.target.checked)}
              style={{ width: 15, height: 15 }}
            />
            <span>Use single model for LLM, TTS, and STT</span>
          </label>

          <div>
            <label style={labelStyle}>LLM model</label>
            <select value={llmModel} onChange={(e) => setLlmModel(e.target.value)} style={inputStyle}>
              <option value="">Select model…</option>
              {(selected?.models ?? []).map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>

          {!singleModel && (
            <>
              <div>
                <label style={labelStyle}>TTS model</label>
                <select value={ttsModel} onChange={(e) => setTtsModel(e.target.value)} style={inputStyle}>
                  <option value="">Select TTS model…</option>
                  {(selected?.models ?? []).map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label style={labelStyle}>STT model</label>
                <select value={sttModel} onChange={(e) => setSttModel(e.target.value)} style={inputStyle}>
                  <option value="">Select STT model…</option>
                  {(selected?.models ?? []).map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
        </div>

        {/* Status + save */}
        {status && (
          <div style={{ fontSize: 12, color: status.startsWith("Saved") ? theme.ok : theme.err }}>
            {status}
          </div>
        )}
        <button
          onClick={handleSave}
          disabled={saving}
          style={{
            width: "100%",
            padding: "10px 16px",
            background: saving ? theme.textDim : theme.accent,
            color: theme.accentText,
            border: "none",
            borderRadius: 10,
            fontSize: 13,
            fontWeight: 700,
            cursor: saving ? "default" : "pointer",
          }}
        >
          {saving ? "Saving…" : "Save & close"}
        </button>
      </div>
    </div>
  );
}