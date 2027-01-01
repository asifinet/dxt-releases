// ── Client-side audio conversion ─────────────────────────────────────────
// The voice-clone pipeline (preview playback + XTTS speaker upload) works
// reliably with 16-bit PCM WAV only. WebView2 can decode virtually anything
// the OS can (including .m4a / AAC), so we decode here and re-encode to WAV
// in the browser — no server round-trip, no extra dependencies.

/** XTTS-v2's native sample rate; resampling client-side keeps uploads small. */
export const XTTS_SAMPLE_RATE = 22050;

const AUDIO_EXT_RE = /\.(m4a|mp4|m4b|aac|mp3|ogg|oga|opus|weba|webm|flac|wav)$/i;

/** True for anything the Web Audio decoder is likely to accept (m4a included). */
export function isConvertibleAudio(file: File | Blob): boolean {
  const type = file.type;
  if (type && (type.startsWith("audio/") || type === "video/mp4")) return true;
  const name = file instanceof File ? file.name : "";
  return AUDIO_EXT_RE.test(name);
}

/**
 * Decode an audio container (wav/mp3/m4a/aac/ogg/flac/webm…) into mono PCM at
 * `targetRate` via the Web Audio API. Throws if the codec is undecodable.
 */
export async function decodeAudioToMonoPcm(
  file: File | Blob,
  targetRate: number = XTTS_SAMPLE_RATE,
): Promise<{ pcm: Float32Array; sampleRate: number }> {
  const AudioCtor =
    window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtor) throw new Error("Web Audio is not available in this webview.");
  const buf = await file.arrayBuffer();

  // decodeAudioData: promise-based on modern Chromium, callback fallback on old.
  const decodeCtx = new AudioCtor();
  let decoded: AudioBuffer;
  try {
    // Copy — decodeAudioData detaches the buffer it is given.
    const copy = buf.slice(0);
    try {
      decoded = await new Promise<AudioBuffer>((resolve, reject) => {
        const p = decodeCtx.decodeAudioData(copy, resolve, reject);
        if (p && typeof (p as Promise<AudioBuffer>).then === "function") {
          (p as Promise<AudioBuffer>).then(resolve, reject);
        }
      });
    } catch {
      decoded = await decodeCtx.decodeAudioData(copy);
    }
  } catch (err) {
    throw new Error(
      `This audio file could not be decoded (${err instanceof Error ? err.message : String(err)}). ` +
        `Try a WAV, MP3 or M4A file.`,
    );
  } finally {
    void decodeCtx.close?.();
  }

  // Downmix to mono.
  const chCount = Math.min(decoded.numberOfChannels, 2);
  const length = decoded.length;
  const mono = new Float32Array(length);
  for (let ch = 0; ch < chCount; ch++) {
    const data = decoded.getChannelData(ch);
    for (let i = 0; i < length; i++) mono[i] = (mono[i] ?? 0) + (data[i] ?? 0) / chCount;
  }

  // Resample to the target rate with an OfflineAudioContext (sample-accurate).
  if (decoded.sampleRate === targetRate) {
    return { pcm: mono, sampleRate: targetRate };
  }
  const frameCount = Math.max(1, Math.ceil((length / decoded.sampleRate) * targetRate));
  const OfflineCtor =
    window.OfflineAudioContext ||
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  if (!OfflineCtor) return { pcm: mono, sampleRate: decoded.sampleRate };
  const offline = new OfflineCtor(1, frameCount, targetRate);
  const src = offline.createBufferSource();
  const resampledBuf = offline.createBuffer(1, length, decoded.sampleRate);
  resampledBuf.copyToChannel(mono, 0);
  src.buffer = resampledBuf;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  return { pcm: rendered.getChannelData(0), sampleRate: targetRate };
}

/** Encode mono 16-bit PCM as a canonical RIFF/WAVE blob. */
export function pcmToWavBlob(pcm: Float32Array, sampleRate: number): Blob {
  const dataBytes = pcm.length * 2;
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // format = PCM
  view.setUint16(22, 1, true); // channels = mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);

  const samples = new Int16Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i] ?? 0));
    samples[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return new Blob([header, samples.buffer], { type: "audio/wav" });
}

/**
 * Convert any decodable audio file (including .m4a) to a 16-bit PCM mono WAV
 * blob at XTTS's native sample rate. Already-WAV input is passed through
 * unchanged (no decode needed) to avoid quality loss.
 */
export async function convertToWavBlob(file: File): Promise<Blob> {
  if (/\.wav$/i.test(file.name) && (!file.type || file.type === "audio/wav" || file.type === "audio/x-wav")) {
    return file;
  }
  const { pcm, sampleRate } = await decodeAudioToMonoPcm(file, XTTS_SAMPLE_RATE);
  return pcmToWavBlob(pcm, sampleRate);
}

/**
 * Always decode + re-encode to a canonical 16-bit PCM mono WAV, even when the
 * input is already named/typed as WAV.
 *
 * The pass-through in `convertToWavBlob` keeps an already-WAV file as-is, but
 * a `.wav` file may still carry a non-PCM codec (float, ADPCM, MP3-in-WAV) or
 * an unusual bit depth that WebView 2's <audio> element rejects with
 * NotSupportedError. Re-encoding guarantees a source the preview player
 * handles natively. Throws if the input cannot be decoded at all.
 */
export async function convertToWavBlobForce(file: File | Blob): Promise<Blob> {
  const { pcm, sampleRate } = await decodeAudioToMonoPcm(file, XTTS_SAMPLE_RATE);
  return pcmToWavBlob(pcm, sampleRate);
}

/** Convert a File to a `data:audio/wav;base64,…` data URL (chunked, no stack overflow). */
export async function convertToWavDataUrl(file: File): Promise<string> {
  const blob = await convertToWavBlob(file);
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:audio/wav;base64,${btoa(binary)}`;
}