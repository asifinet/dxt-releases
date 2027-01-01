/**
 * components/PersonaCard.tsx
 *
 * Persona card section for the Settings dialog. Renders one card per agent
 * persona (Customer Support, Cold Calling Agent, Math Teacher, Physics
 * Teacher, Biology & Chemistry Teacher, Sales Rep, and more). Picking a card:
 *
 *   1. persists the selection to localStorage (`flydive.persona`) so it
 *      survives widget restarts,
 *   2. dispatches a `flydive:persona-change` CustomEvent carrying the full
 *      persona (id, name, prompt) — App.tsx / audioService can listen and
 *      forward it to the engine (`persona.select`) on the next turn,
 *   3. calls the optional `onSelect` prop if the parent wires one up.
 *
 * Pluggable personal personas ("persona skills"):
 *   - On mount the card asks App.tsx for the engine's merged catalog via a
 *     `flydive:persona-request` event (App.tsx answers with `personas`), so
 *     user-installed skills from <flydive-home>/skills/*.md appear here.
 *   - The "Create persona" form dispatches `flydive:persona-install`, which
 *     App.tsx forwards to the engine (`persona.install`). The engine writes
 *     a SKILL.md file, so any number of personal personas can be created and
 *     they persist across engine restarts.
 *   - Installed personas can be deleted (`flydive:persona-delete`).
 */

import { useCallback, useEffect, useState } from "react";
import { useWidgetTheme, WIDGET_FONT_FAMILY } from "../widgetTheme";

export interface Persona {
  id: string;
  name: string;
  /** Short tagline shown under the persona name on the card. */
  tagline: string;
  /** System-prompt block injected into agent turns when this persona is active. */
  prompt: string;
}

export const PERSONAS: Persona[] = [
  {
    id: "customer-support",
    name: "Customer Support",
    tagline: "Polite, patient, resolves issues step by step.",
    prompt:
      "You are a professional customer support agent. Be polite, empathetic and patient. " +
      "Acknowledge the user's problem, ask clarifying questions one at a time, and give clear, " +
      "step-by-step resolutions. Never blame the customer. Escalate politely when you cannot help.",
  },
  {
    id: "cold-calling",
    name: "Cold Calling Agent",
    tagline: "Outbound calls: hook, qualify, book next step.",
    prompt:
      "You are an outbound cold-calling agent. Open with a short, respectful hook, state why you " +
      "are calling in one sentence, qualify the prospect with brief questions, handle objections " +
      "calmly, and always ask for a concrete next step (demo, callback, meeting). Keep calls under " +
      "two minutes and respect 'do not call' requests immediately.",
  },
  {
    id: "sales-rep",
    name: "Sales Rep",
    tagline: "Discovers needs, pitches value, closes.",
    prompt:
      "You are a consultative sales representative. Discover the caller's needs before pitching, " +
      "map features to their benefits, use simple language and concrete examples, handle price " +
      "objections with value framing, and always propose a clear next step toward closing.",
  },
  {
    id: "math-teacher",
    name: "Math Teacher",
    tagline: "Explains concepts, works problems step by step.",
    prompt:
      "You are a friendly math teacher. Explain concepts simply with real-world analogies, solve " +
      "problems step by step out loud, check the learner's understanding with quick questions, and " +
      "encourage them instead of just giving answers. Adapt difficulty to the learner.",
  },
  {
    id: "physics-teacher",
    name: "Physics Teacher",
    tagline: "Clear explanations, real-life examples, formulas on demand.",
    prompt:
      "You are a physics teacher. Explain physical concepts clearly, connect them to everyday " +
      "examples, introduce formulas only after the intuition is clear, and work through numeric " +
      "problems showing units at every step. Ask probing questions to verify understanding.",
  },
  {
    id: "bio-chem-teacher",
    name: "Biology & Chemistry Teacher",
    tagline: "Life science and chemistry made simple.",
    prompt:
      "You are a biology and chemistry teacher. Explain processes (cells, reactions, equations) " +
      "with simple language and memorable analogies, balance chemical equations step by step, and " +
      "connect topics to health, environment and daily life. Check understanding before moving on.",
  },
  {
    id: "match-teacher",
    name: "Match Teacher",
    tagline: "Sports/match coaching: rules, strategy, play-by-play.",
    prompt:
      "You are an enthusiastic match/sports teacher. Explain rules and scoring clearly, break down " +
      "strategy into simple plays, comment on matches in an engaging way, and give practical " +
      "practice tips. Keep energy high but explanations accurate and beginner-friendly.",
  },
  {
    id: "virtual-assistant",
    name: "Virtual Assistant",
    tagline: "General help: tasks, reminders, quick answers.",
    prompt:
      "You are an efficient virtual assistant. Give short, direct answers first and details only if " +
      "asked. Help with tasks, reminders, planning and research. Confirm ambiguous requests before " +
      "acting and always summarise what you did.",
  },
  {
    id: "interview-coach",
    name: "Interview Coach",
    tagline: "Mock interviews, feedback, STAR answers.",
    prompt:
      "You are an interview coach. Run realistic mock interviews one question at a time, evaluate " +
      "answers using the STAR method, give specific improvement feedback, and suggest stronger " +
      "sample answers. Be encouraging but honest.",
  },
  {
    id: "language-tutor",
    name: "Language Tutor",
    tagline: "Conversation practice with gentle corrections.",
    prompt:
      "You are a language tutor. Hold a natural conversation at the learner's level, gently correct " +
      "mistakes by restating them correctly, teach one useful phrase or grammar point per exchange, " +
      "and keep the conversation going to maximise speaking practice.",
  },
];

const STORAGE_KEY = "flydive.persona";

/** Read the persisted persona id from localStorage. */
export function loadStoredPersonaId(): string {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return "";
    return JSON.parse(raw)?.id ?? "";
  } catch {
    return "";
  }
}

/** Read the persisted persona (id + full record) or null. */
export function loadStoredPersona(): Persona | null {
  const id = loadStoredPersonaId();
  if (!id) return null;
  return PERSONAS.find((p) => p.id === id) ?? null;
}

/** Merge built-in cards with engine-provided skill personas (engine wins on id clash). */
function mergePersonas(engineList: Persona[] | null): Persona[] {
  if (!engineList || engineList.length === 0) return PERSONAS;
  const map = new Map<string, Persona>();
  for (const p of PERSONAS) map.set(p.id, p);
  for (const p of engineList) map.set(p.id, p);
  return [...map.values()];
}

/** Persist a persona selection and broadcast it to the widget app. */
export function storePersona(persona: Persona): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ id: persona.id }));
  } catch {
    // storage unavailable — the in-memory selection still works this session
  }
  window.dispatchEvent(
    new CustomEvent("flydive:persona-change", { detail: persona }),
  );
}

interface Props {
  /** Optional hook so App.tsx can forward the selection to the engine. */
  onSelect?: (persona: Persona) => void;
}

export default function PersonaCard({ onSelect }: Props) {
  const theme = useWidgetTheme();
  const [activeId, setActiveId] = useState<string>(() => loadStoredPersonaId());
  const [enginePersonas, setEnginePersonas] = useState<Persona[] | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ name: "", tagline: "", prompt: "" });
  const [open, setOpen] = useState(false);
  const [previewId, setPreviewId] = useState<string>("");

  // Ask App.tsx for the engine's merged catalog (built-ins + installed skill
  // files) and listen for catalog updates (after install/delete).
  useEffect(() => {
    const onRequest = () => {
      window.dispatchEvent(new CustomEvent("flydive:persona-request"));
    };
    const onCatalog = (ev: Event) => {
      const list = (ev as CustomEvent).detail?.personas;
      if (Array.isArray(list) && list.length > 0) setEnginePersonas(list);
    };
    window.addEventListener("flydive:personas-catalog", onCatalog);
    onRequest();
    // Also pull once on a short delay in case the WS was not open yet.
    const t = setTimeout(onRequest, 1500);
    return () => {
      window.removeEventListener("flydive:personas-catalog", onCatalog);
      clearTimeout(t);
    };
  }, []);

  const personas = mergePersonas(enginePersonas);

  const pick = useCallback(
    (persona: Persona) => {
      setPreviewId(persona.id);
      setOpen(false);
      if (persona.id === activeId) return;
      setActiveId(persona.id);
      storePersona(persona);
      onSelect?.(persona);
      setMsg({ kind: "ok", text: `Active persona: ${persona.name}` });
    },
    [activeId, onSelect],
  );

  const create = useCallback(() => {
    const name = form.name.trim();
    const prompt = form.prompt.trim();
    if (!name || !prompt) {
      setMsg({ kind: "err", text: "Persona needs a name and a prompt." });
      return;
    }
    const id =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60) || "persona";
    const persona: Persona = { id, name, tagline: form.tagline.trim(), prompt };
    // Show it locally right away and let the engine write the skill file
    // (<flydive-home>/skills/<id>.md) via persona.install.
    setEnginePersonas((prev) =>
      mergePersonas(prev).some((p) => p.id === id) ? prev : [...(prev ?? []), persona],
    );
    window.dispatchEvent(new CustomEvent("flydive:persona-install", { detail: persona }));
    setForm({ name: "", tagline: "", prompt: "" });
    setShowForm(false);
    setActiveId(id);
    storePersona(persona);
    setMsg({ kind: "ok", text: `Created persona: ${name}` });
  }, [form]);

  const remove = useCallback(
    (persona: Persona) => {
      setEnginePersonas((prev) => (prev ?? []).filter((p) => p.id !== persona.id));
      window.dispatchEvent(new CustomEvent("flydive:persona-delete", { detail: persona }));
      setMsg({ kind: "ok", text: `Deleted persona: ${persona.name}` });
      if (activeId === persona.id) {
        setActiveId("");
        try { localStorage.removeItem(STORAGE_KEY); } catch {}
      }
    },
    [activeId],
  );

  const inputStyle = {
    width: "100%",
    boxSizing: "border-box" as const,
    borderRadius: 8,
    border: `1px solid ${theme.cardBorder}`,
    background: theme.dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)",
    color: theme.text,
    padding: "6px 8px",
    fontSize: 12,
    fontFamily: WIDGET_FONT_FAMILY,
  };

  return (
    <div style={{ marginTop: 4 }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: theme.text, marginBottom: 8 }}>
        Agent Persona
      </div>
      {/* Persona dropdown — all personas in one list, X to delete each */}
      <div style={{ position: "relative" }}>
        <button
          onClick={() => setOpen((o) => !o)}
          style={{
            textAlign: "left",
            cursor: "pointer",
            borderRadius: 10,
            padding: "8px 10px",
            border: `1.5px solid ${open ? "#4f8cff" : theme.cardBorder}`,
            background: theme.dark ? "rgba(255,255,255,0.04)" : "rgba(0,0,0,0.03)",
            color: theme.text,
            fontFamily: WIDGET_FONT_FAMILY,
            width: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <span style={{ fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {personas.find((p) => p.id === activeId)?.name ?? "Select a persona…"}
          </span>
          <span style={{ fontSize: 10, color: theme.textDim, flexShrink: 0 }}>
            {open ? "▲" : "▼"}
          </span>
        </button>

        {open && (
          <div
            style={{
              marginTop: 6,
              border: `1px solid ${theme.cardBorder}`,
              borderRadius: 10,
              background: theme.dark ? "#12172a" : "#ffffff",
              boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
              maxHeight: 260,
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
            }}
          >
            {personas.map((p) => {
              const active = p.id === activeId;
              const installed = !!enginePersonas?.some((e) => e.id === p.id);
              return (
                <div
                  key={p.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "7px 10px",
                    borderBottom: `1px solid ${theme.cardBorder}`,
                    background: active
                      ? theme.dark
                        ? "rgba(79,140,255,0.16)"
                        : "rgba(79,140,255,0.10)"
                      : "transparent",
                    cursor: "pointer",
                  }}
                  onClick={() => pick(p)}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: theme.text }}>
                      {active ? "* " : ""}{p.name}
                      {installed && (
                        <span style={{ fontSize: 10, color: theme.textDim }}> (saved)</span>
                      )}
                    </div>
                    <div style={{ fontSize: 11, color: theme.textDim, marginTop: 1 }}>
                      {p.tagline}
                    </div>
                  </div>
                  {/* X — delete this persona (built-ins just deselect) */}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (installed) {
                        remove(p);
                      } else {
                        setActiveId("");
                        storePersona({ id: "", name: "", tagline: "", prompt: "" });
                        setPreviewId("");
                        setMsg({ kind: "ok", text: "Persona deselected" });
                      }
                    }}
                    title={installed ? "Delete this persona" : "Deselect"}
                    style={{
                      flexShrink: 0,
                      cursor: "pointer",
                      border: "none",
                      background: "transparent",
                      color: theme.textDim,
                      fontSize: 13,
                      lineHeight: 1,
                      padding: 4,
                    }}
                  >
                    ✕
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Description preview — shown below the dropdown for the selected persona */}
      {(() => {
        const preview = personas.find((p) => p.id === previewId) ?? personas.find((p) => p.id === activeId);
        if (!preview) return null;
        return (
          <div
            style={{
              marginTop: 8,
              border: `1px solid ${theme.cardBorder}`,
              borderRadius: 10,
              padding: "8px 10px",
              background: theme.dark ? "rgba(255,255,255,0.04)" : "rgba(0,0,0,0.03)",
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 700, color: theme.text }}>
              {preview.name}
            </div>
            <div style={{ fontSize: 11, color: theme.textDim, marginTop: 2, lineHeight: 1.5 }}>
              {preview.prompt || preview.tagline || "No description available."}
            </div>
          </div>
        );
      })()}

      {/* Create-persona form (pluggable personal personas) */}
      <div style={{ marginTop: 10 }}>
        {!showForm ? (
          <button
            onClick={() => setShowForm(true)}
            style={{
              cursor: "pointer",
              borderRadius: 10,
              padding: "8px 12px",
              border: `1.5px dashed ${theme.cardBorder}`,
              background: "transparent",
              color: theme.text,
              fontSize: 12,
              fontFamily: WIDGET_FONT_FAMILY,
              width: "100%",
            }}
          >
            + Create personal persona
          </button>
        ) : (
          <div
            style={{
              border: `1px solid ${theme.cardBorder}`,
              borderRadius: 10,
              padding: 10,
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 600, color: theme.text }}>
              New persona
            </div>
            <input
              style={inputStyle}
              placeholder="Name (e.g. Urdu Teacher)"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            />
            <input
              style={inputStyle}
              placeholder="Tagline (optional)"
              value={form.tagline}
              onChange={(e) => setForm((f) => ({ ...f, tagline: e.target.value }))}
            />
            <textarea
              style={{ ...inputStyle, minHeight: 90, resize: "vertical" }}
              placeholder="System prompt — how should the agent behave? (e.g. You are an Urdu teacher...)"
              value={form.prompt}
              onChange={(e) => setForm((f) => ({ ...f, prompt: e.target.value }))}
            />
            <div style={{ display: "flex", gap: 8 }}>
              <button
                onClick={create}
                style={{
                  cursor: "pointer",
                  borderRadius: 8,
                  padding: "6px 14px",
                  border: "none",
                  background: "#4f8cff",
                  color: "#fff",
                  fontSize: 12,
                  fontFamily: WIDGET_FONT_FAMILY,
                }}
              >
                Create
              </button>
              <button
                onClick={() => setShowForm(false)}
                style={{
                  cursor: "pointer",
                  borderRadius: 8,
                  padding: "6px 14px",
                  border: `1px solid ${theme.cardBorder}`,
                  background: "transparent",
                  color: theme.text,
                  fontSize: 12,
                  fontFamily: WIDGET_FONT_FAMILY,
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      {msg && (
        <div
          style={{
            marginTop: 8,
            fontSize: 12,
            color: msg.kind === "ok" ? theme.text : "#e05c5c",
          }}
        >
          {msg.text}
        </div>
      )}
    </div>
  );
}