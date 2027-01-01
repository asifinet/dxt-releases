// ─── flyDive · language detection + LLM reply-language policy ──────────────
//
// The user speaks Urdu, English, or a mix. Before every agent turn the
// transcript is classified by script so:
//   • the LLM is explicitly told which language to answer in (the widget's
//     system prompt gets a "Reply in X" directive), and
//   • the TTS voice / rate can be matched to that language.
//
// Detection is script-based (no ML model needed): Urdu uses the Arabic block,
// Devanagari/Punjabi-Gurmukhi etc. get their own buckets; Latin text falls back
// to a small stop-word heuristic between English and romanised Urdu (Urdish).

export type DetectedLanguage =
  | "urdu"
  | "english"
  | "roman-urdu"
  | "hindi"
  | "arabic"
  | "mixed"
  | "unknown";

/** Unicode ranges that identify a script. */
const SCRIPT_RANGES: Array<{ name: DetectedLanguage; re: RegExp }> = [
  { name: "urdu",    re: /[\u0600-\u06FF\u0750-\u077F]/ },      // Arabic/Urdu block
  { name: "hindi",   re: /[\u0900-\u097F]/ },                    // Devanagari
];

/** Common English function words used to disambiguate latin text. */
const ENGLISH_STOPWORDS = new Set([
  "the","is","are","was","were","of","and","to","in","on","at","for","with",
  "what","how","why","when","where","who","can","could","should","would",
  "please","tell","show","open","find","search","play","this","that","it",
  "you","your","me","my","do","does","did","not","yes","no","ok","okay",
]);

/** Markers of romanised Urdu written in latin script (Urdish). */
const ROMAN_URDU_MARKERS = new Set([
  "kya","kyu","kyun","hai","hain","tha","thi","ko","se","ka","ki","ke","me",
  "mein","aur","bhi","nahi","kar","karo","karta","batao","batao","chahiye",
  "aap","tum","mujhe","mujay","pyar","dost","theek","bilkul","jaldi","abhi",
]);

/** Score a latin sentence: >0 english-leaning, <0 urdu-leaning. */
function scoreLatin(text: string): number {
  const words = text.toLowerCase().split(/\s+/).map(w => w.replace(/[^a-z]/g, "")).filter(Boolean);
  if (!words.length) return 0;
  let en = 0, ur = 0;
  for (const w of words) {
    if (ENGLISH_STOPWORDS.has(w)) en += 1;
    if (ROMAN_URDU_MARKERS.has(w)) ur += 1;
  }
  return en - ur;
}

/**
 * Detect the dominant language of a transcript.
 * Script detection wins when enough characters belong to one script; latin
 * text is classified by stop-word heuristics, defaulting to english.
 */
export function detectLanguage(text: string): DetectedLanguage {
  const clean = (text || "").trim();
  if (!clean) return "unknown";

  let arabic = 0, devanagari = 0, latin = 0;
  for (const ch of clean) {
    const cp = ch.codePointAt(0)!;
    if ((cp >= 0x0600 && cp <= 0x077F)) arabic++;
    else if (cp >= 0x0900 && cp <= 0x097F) devanagari++;
    else if ((cp >= 0x41 && cp <= 0x5A) || (cp >= 0x61 && cp <= 0x7A)) latin++;
  }

  const total = arabic + devanagari + latin;
  if (total === 0) return "unknown";

  // Strong script presence decides immediately.
  if (arabic / total >= 0.3 && arabic >= 8) {
    // Arabic block could also be pure Arabic; Urdu is far more likely for
    // this user, and both share the same TTS voice family anyway.
    return devanagari / total >= 0.3 ? "mixed" : "urdu";
  }
  if (devanagari / total >= 0.3) return "hindi";

  // Latin text: stop-word heuristic, fall back to english.
  const s = scoreLatin(clean);
  if (s < -1) return "roman-urdu";
  if (latin >= 4 && Math.abs(s) <= 1) {
    // Ambiguous short latin phrase — check for urdu markers once more.
    return [...ROMAN_URDU_MARKERS].some(m => clean.toLowerCase().includes(m)) ? "roman-urdu" : "english";
  }
  return "english";
}

/** Human-readable name of a language (used in logs + the UI). */
export function languageLabel(lang: DetectedLanguage): string {
  switch (lang) {
    case "urdu": return "Urdu";
    case "english": return "English";
    case "roman-urdu": return "Roman Urdu";
    case "hindi": return "Hindi";
    case "arabic": return "Arabic";
    case "mixed": return "Mixed";
    default: return "Unknown";
  }
}

/**
 * The directive appended to the system prompt so the LLM answers in the same
 * language the user spoke. Kept short and imperative — small local models
 * follow explicit one-line directives far better than prose instructions.
 */
export function llmLanguageDirective(lang: DetectedLanguage): string {
  switch (lang) {
    case "urdu":
      return "The user is speaking Urdu. You MUST reply in Urdu script (اردو میں جواب دیں). Keep code/commands in English.";
    case "roman-urdu":
      return "The user is writing romanised Urdu (Urdish). Reply in the same romanised Urdu style, or offer Urdu script if helpful. Keep code/commands in English.";
    case "hindi":
      return "The user is speaking Hindi. Reply in Hindi (Devanagari). Keep code/commands in English.";
    case "arabic":
      return "The user is writing Arabic. Reply in Arabic. Keep code/commands in English.";
    case "mixed":
      return "The user mixed scripts/languages. Mirror the dominant language of the user's last message. Keep code/commands in English.";
    default:
      return ""; // english / unknown → no directive needed
  }
}

/**
 * Per-language TTS guidance. Urdu reads better slightly slower; romanised
 * Urdu should NOT go to an Urdu-script voice (the TTS would mangle it).
 */
export interface LanguageVoiceHint {
  /** Preferred provider voice hint substring (matched against /v1/voices ids/names, case-insensitive). */
  voiceContains?: string[];
  /** Speech-rate multiplier applied on top of the user's rate setting. */
  rateMul: number;
}

export const LANGUAGE_VOICE_HINTS: Record<DetectedLanguage, LanguageVoiceHint> = {
  "urdu":       { voiceContains: ["urdu", "ur-PK"], rateMul: 1.0 },
  "roman-urdu": { voiceContains: ["urdu", "ur-PK"], rateMul: 0.95 },
  "hindi":      { voiceContains: ["hi-IN", "hindi"], rateMul: 1.0 },
  "arabic":     { voiceContains: ["ar-", "arabic"], rateMul: 1.0 },
  "english":    { voiceContains: [], rateMul: 1.0 },
  "mixed":      { voiceContains: [], rateMul: 1.0 },
  "unknown":    { voiceContains: [], rateMul: 1.0 },
};

/**
 * Pick a voice id for the detected language from the provider's /v1/voices
 * list. Returns null when no better match exists (caller keeps its default).
 */
export function pickVoiceForLanguage(
  voices: Array<{ id?: string; name?: string; locale?: string; lang?: string }>,
  lang: DetectedLanguage,
): string | null {
  const hints = LANGUAGE_VOICE_HINTS[lang];
  if (!hints || !hints.voiceContains?.length) return null;
  for (const v of voices) {
    const hay = `${v.id ?? ""} ${v.name ?? ""} ${v.locale ?? ""} ${v.lang ?? ""}`.toLowerCase();
    if (hints.voiceContains.some(token => hay.includes(token.toLowerCase()))) {
      return v.id ?? null;
    }
  }
  return null;
}