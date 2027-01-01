/**
 * flyDive widget — shared theme tokens.
 *
 * The widget modals follow the OS colour scheme (Windows / Linux / macOS
 * light or dark) via `prefers-color-scheme`, so the settings dialog blends
 * with the desktop instead of forcing a fixed dark palette.
 *
 * Typography matches the dxtcli main chat: the native system font stack
 * (Segoe UI on Windows, SF Pro on macOS, default sans on Linux).
 */

/** System font stack used by the dxtcli main chat. */
export const WIDGET_FONT_FAMILY =
  'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

export interface WidgetTheme {
  /** Opaque card background (white in light scheme, dark in dark scheme). */
  cardBg: string;
  /** Card border. */
  cardBorder: string;
  /** Primary text colour. */
  text: string;
  /** Secondary / label text. */
  textDim: string;
  /** Input & select background. */
  inputBg: string;
  /** Input & select border. */
  inputBorder: string;
  /** Accent colour (buttons, links, highlights). */
  accent: string;
  /** Accent text on filled buttons. */
  accentText: string;
  /** Subtle chip / pill background. */
  chipBg: string;
  /** Connected status colour. */
  ok: string;
  /** Soft background for success/confirm buttons. */
  okBg: string;
  /** Border for success/confirm buttons. */
  okBorder: string;
  /** Error / offline status colour. */
  err: string;
  /** Optional soft panel background for nested sub-sections. */
  panelBg?: string;
  /** Whether this is the dark scheme (used for shadows etc.). */
  dark: boolean;
}

const DARK: WidgetTheme = {
  // Opaque dark card background so the dialog is readable over any desktop.
  cardBg: "#1c1c22",
  cardBorder: "rgba(255,255,255,0.16)",
  text: "#f2f2f5",
  textDim: "#b4b4be",
  inputBg: "rgba(255,255,255,0.08)",
  inputBorder: "rgba(255,255,255,0.22)",
  accent: "#818cf8",
  accentText: "#ffffff",
  chipBg: "rgba(255,255,255,0.10)",
  ok: "#34d399",
  okBg: "rgba(52,211,153,0.14)",
  okBorder: "rgba(52,211,153,0.35)",
  err: "#f87171",
  dark: true,
};

const LIGHT: WidgetTheme = {
  // Opaque white card background so the dialog is readable over any desktop.
  cardBg: "#ffffff",
  cardBorder: "rgba(0,0,0,0.14)",
  text: "#1c1c22",
  textDim: "#5a5a64",
  inputBg: "rgba(0,0,0,0.05)",
  inputBorder: "rgba(0,0,0,0.22)",
  accent: "#4f46e5",
  accentText: "#ffffff",
  chipBg: "rgba(0,0,0,0.06)",
  ok: "#059669",
  okBg: "rgba(5,150,105,0.12)",
  okBorder: "rgba(5,150,105,0.35)",
  err: "#dc2626",
  dark: false,
};

/**
 * React hook: returns the widget theme.
 *
 * Forced to the LIGHT theme (the previous git light palette) per user request,
 * regardless of the OS colour scheme — the user's Windows is in dark mode but
 * they want the settings dialog light. To follow the OS scheme again instead,
 * replace the body with a `prefers-color-scheme` matchMedia hook returning
 * `dark ? DARK : LIGHT`.
 */
export function useWidgetTheme(): WidgetTheme {
  return LIGHT;
}