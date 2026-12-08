// Voice input for Find a verse. Loaded only when someone taps Speak or uses private voice.
// Audio is held in memory just long enough to turn it into text and is never stored.
import { VOICE_CACHE, type PrivateModel } from './models';
import type { VoiceReply, VoiceRequest } from './whisper.worker';

export interface Listening { stop(): void; cancel(): void }
export interface VoiceHooks {
  /** Local microphone samples for an optional visualizer; null when unavailable. Returns its cleanup. */
  audio?(stream: MediaStream | null): () => void;
  /** The words heard so far, while still listening. */
  interim(text: string): void;
  /** The finished transcript. Empty when nothing was heard. */
  final(text: string): void;
  phase(phase: 'listening' | 'preparing' | 'transcribing'): void;
  error(message: string): void;
}

/** The longest private recording. Whisper reads 30 seconds at a time. */
export const MAX_RECORDING_MS = 30_000;

interface Recognition extends EventTarget {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number;
  start(): void; stop(): void; abort(): void;
  onresult: ((event: { resultIndex?: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}
type RecognitionConstructor = new () => Recognition;
const speechApi = () => {
  const w = window as unknown as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};
export const browserSpeechSupported = () => typeof speechApi() === 'function';
export const privateVoiceSupported = () => Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder === 'function' &&
  typeof Worker === 'function' && typeof WebAssembly === 'object' && 'caches' in window;

const BLOCKED = 'Microphone access is blocked. Allow the microphone for this site in your browser settings, or type instead.';

/** Web Speech exposes no microphone stream. Sample locally only after its listening/permission event. */
function browserAudio(audio: VoiceHooks['audio']): { start(): void; release(): void } {
  let released = false;
  let requested = false;
  let stream: MediaStream | null = null;
  let clear: (() => void) | undefined;
  return {
    start: () => {
      if (!audio || requested || released) return;
      requested = true;
      void (async () => {
        try {
          const captured = await microphone();
          if (released) { captured.getTracks().forEach(track => track.stop()); return; }
          stream = captured;
          clear = audio(stream);
        } catch {
          if (!released) clear = audio(null);
        }
      })();
    },
    release: () => {
      released = true;
      clear?.();
      clear = undefined;
      stream?.getTracks().forEach(track => track.stop());
      stream = null;
    },
  };
}

export function speechError(code: string): string {
  switch (code) {
    case 'not-allowed': case 'service-not-allowed': case 'NotAllowedError': case 'SecurityError': return BLOCKED;
    case 'no-speech': return 'Nothing was heard. Tap Speak and try again, a little closer to the microphone.';
    case 'audio-capture': case 'NotFoundError': case 'OverconstrainedError': return 'No microphone was found. Connect one, or type instead.';
    case 'NotReadableError': return 'The microphone is being used by another app. Close it, or type instead.';
    case 'network': return 'The browser speech service could not be reached. Check your connection, or choose private voice in Settings.';
    case 'language-not-supported': return 'The browser speech service does not support English here. Choose private voice in Settings, or type instead.';
    default: return 'Voice input stopped unexpectedly. Please try again, or type instead.';
  }
}

/** Browser speech service (Web Speech API). The browser may send audio to its provider; Chrome sends it to Google. */
export function listenWithBrowser(hooks: VoiceHooks): Listening {
  const Api = speechApi();
  if (!Api) throw new Error('This browser has no speech service. Choose private voice in Settings, or type instead.');
  const recognition = new Api();
  recognition.lang = 'en-GB';
  recognition.interimResults = true;
  recognition.continuous = false;
  recognition.maxAlternatives = 1;
  let heard = '';
  let finished = false;
  const audio = browserAudio(hooks.audio);
  recognition.onstart = () => { if (!finished) audio.start(); };
  recognition.onresult = event => {
    if (finished) return;
    const results = Array.from(event.results);
    heard = results.filter(result => result.isFinal).map(result => result[0].transcript).join(' ').replace(/\s+/g, ' ').trim();
    hooks.interim(results.map(result => result[0].transcript).join(' ').replace(/\s+/g, ' ').trim());
  };
  recognition.onerror = event => {
    if (finished) return;
    finished = true;
    audio.release();
    if (event.error === 'aborted') return;
    hooks.error(speechError(event.error));
  };
  recognition.onend = () => {
    if (finished) return;
    finished = true;
    audio.release();
    hooks.final(heard);
  };
  try { recognition.start(); }
  catch (error) { audio.release(); throw error; }
  hooks.phase('listening');
  return {
    stop: () => { audio.release(); recognition.stop(); },
    cancel: () => { finished = true; audio.release(); recognition.abort(); },
  };
}

let worker: Worker | null = null;
function voiceWorker(): Worker {
  worker ??= new Worker(new URL('./whisper.worker.ts', import.meta.url), { type: 'module', name: 'verse-recall-voice' });
  return worker;
}
/** Sends one request to the private voice worker and resolves with its final reply. */
function ask(request: VoiceRequest, update?: (reply: VoiceReply) => void, transfer: Transferable[] = []): Promise<VoiceReply> {
  const w = voiceWorker();
  return new Promise((resolve, reject) => {
    const done = (reply: VoiceReply) => { w.removeEventListener('message', listen); w.removeEventListener('error', fail); resolve(reply); };
    const listen = (event: MessageEvent<VoiceReply>) => {
      const reply = event.data;
      if (reply.type === 'progress' || reply.type === 'preparing') update?.(reply);
      else done(reply);
    };
    const fail = (event: ErrorEvent) => {
      event.preventDefault();
      w.removeEventListener('message', listen);
      w.removeEventListener('error', fail);
      worker = null;
      reject(new Error('Private voice could not start in this browser. Type instead, or choose the browser speech service in Settings.'));
    };
    w.addEventListener('message', listen);
    w.addEventListener('error', fail);
    w.postMessage(request, transfer);
  });
}
const unwrap = (reply: VoiceReply) => { if (reply.type === 'error') throw new Error(reply.message); return reply; };

/** Whether every private voice file for this model is on the device. Full integrity checks run before each use. */
export async function privateDownloaded(model: PrivateModel): Promise<boolean> {
  const reply = unwrap(await ask({ type: 'check', model }));
  return reply.type === 'status' && reply.downloaded;
}
export async function downloadPrivate(model: PrivateModel, progress: (loaded: number, total: number) => void): Promise<void> {
  unwrap(await ask({ type: 'download', model }, reply => { if (reply.type === 'progress') progress(reply.loaded, reply.total); }));
}
/** Stops any download in progress. */
export function cancelPrivate(): void {
  worker?.terminate();
  worker = null;
}
export async function removePrivate(): Promise<void> {
  cancelPrivate();
  await caches.delete(VOICE_CACHE);
}

/** Decodes a recording to 16 kHz mono samples, the format Whisper expects. */
async function samples(recording: Blob): Promise<Float32Array> {
  const context = new AudioContext({ sampleRate: 16_000 });
  try {
    const audio = await context.decodeAudioData(await recording.arrayBuffer());
    const mono = new Float32Array(audio.length);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const channel = audio.getChannelData(c);
      for (let i = 0; i < mono.length; i++) mono[i] += channel[i] / audio.numberOfChannels;
    }
    return mono;
  } finally { void context.close(); }
}

/** Asks for the microphone only when the user starts listening, and explains a refusal plainly. */
async function microphone(): Promise<MediaStream> {
  try { return await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); }
  catch (error) { throw new Error(speechError(error instanceof DOMException ? error.name : '')); }
}

/** Private voice: records until stopped (or 30 seconds), then transcribes on this device. */
export async function listenPrivately(model: PrivateModel, hooks: VoiceHooks): Promise<Listening> {
  const stream = await microphone();
  let recorder: MediaRecorder;
  try { recorder = new MediaRecorder(stream); }
  catch (error) { stream.getTracks().forEach(track => track.stop()); throw error; }
  const clearAudio = hooks.audio?.(stream);
  let chunks: Blob[] = [];
  let cancelled = false;
  const release = () => { clearTimeout(limit); clearAudio?.(); stream.getTracks().forEach(track => track.stop()); };
  const stop = () => { if (recorder.state === 'recording') recorder.stop(); release(); };
  const limit = setTimeout(stop, MAX_RECORDING_MS);
  recorder.addEventListener('error', () => {
    cancelled = true;
    release();
    hooks.error('Microphone recording failed. Please try again, or type instead.');
  });
  recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
  recorder.addEventListener('stop', async () => {
    release();
    const recording = new Blob(chunks, { type: recorder.mimeType });
    chunks = [];
    if (cancelled) return;
    hooks.phase('transcribing');
    try {
      if (!recording.size) return hooks.final('');
      const audio = await samples(recording);
      const reply = unwrap(await ask({ type: 'transcribe', model, audio }, r => { if (r.type === 'preparing') hooks.phase('preparing'); }, [audio.buffer]));
      hooks.final(reply.type === 'text' ? reply.text : '');
    } catch (error) {
      hooks.error(error instanceof Error ? error.message : 'Private voice could not understand the recording. Please try again.');
    }
  });
  try { recorder.start(); }
  catch (error) { release(); throw error; }
  hooks.phase('listening');
  return {
    stop,
    cancel: () => { cancelled = true; stop(); },
  };
}


/** Live listening: finished pieces of transcript arrive one at a time, for as long as it runs. */
export interface LiveHooks {
  audio?: VoiceHooks['audio'];
  /** A finished piece of transcript. */
  text(segment: string): void;
  /** Words heard so far that are not finished yet (browser engine only). */
  interim(text: string): void;
  /** The private engine is loading or turning a piece of audio into text. */
  working(busy: boolean): void;
  error(message: string): void;
  /** Listening has fully stopped and every piece has been handled. */
  ended(): void;
}
/** Private live mode records this long before each piece is transcribed. */
export const LIVE_CHUNK_MS = 8_000;

/** Browser speech service, listening continuously. It restarts after pauses, as the service ends sessions on its own. */
export function liveWithBrowser(hooks: LiveHooks): Listening {
  const Api = speechApi();
  if (!Api) throw new Error('This browser has no speech service. Choose private voice in Settings, or type instead.');
  let recognition: Recognition;
  let stopped = false;
  const audio = browserAudio(hooks.audio);
  const restarts: number[] = [];
  const begin = () => {
    const r = new Api();
    recognition = r;
    r.onstart = () => { if (!stopped) audio.start(); };
    r.lang = 'en-GB';
    r.interimResults = true;
    r.continuous = true;
    r.maxAlternatives = 1;
    const sent = new Set<number>();
    r.onresult = event => {
      let interim = '';
      for (let i = event.resultIndex ?? 0; i < event.results.length; i++) {
        const result = event.results[i];
        if (!result.isFinal) interim += result[0].transcript;
        else if (!sent.has(i)) { sent.add(i); hooks.text(result[0].transcript.trim()); }
      }
      hooks.interim(interim.trim());
    };
    r.onerror = event => {
      if (stopped || event.error === 'no-speech' || event.error === 'aborted') return;
      stopped = true;
      audio.release();
      hooks.error(speechError(event.error));
    };
    r.onend = () => {
      if (stopped) { audio.release(); return hooks.ended(); }
      const now = Date.now();
      restarts.push(now);
      while (restarts.length && now - restarts[0] > 1_000) restarts.shift();
      if (restarts.length >= 3) {
        stopped = true;
        audio.release();
        hooks.error('The browser speech service keeps stopping. Live listening has ended; please try again.');
        return hooks.ended();
      }
      try { begin(); }
      catch (error) {
        stopped = true;
        audio.release();
        hooks.error(error instanceof Error ? error.message : 'The browser speech service could not restart.');
        hooks.ended();
      }
    };
    r.start();
  };
  try { begin(); }
  catch (error) { audio.release(); throw error; }
  const end = () => { if (stopped) return; stopped = true; audio.release(); recognition.stop(); };
  return { stop: end, cancel: () => { stopped = true; audio.release(); recognition.abort(); } };
}

/** Whisper hears silence as captions such as "[BLANK_AUDIO]" or "(music)"; those are not speech. */
const spoken = (text: string) => text.replace(/\[[^\]]*\]|\([^)]*\)/gu, ' ').replace(/\s+/gu, ' ').trim();

/**
 * Private live mode: records successive pieces of audio and transcribes each on this device while the next is
 * recorded. Every piece stays in memory only and is dropped once it has been turned into text.
 */
export async function livePrivately(model: PrivateModel, hooks: LiveHooks, chunkMs = LIVE_CHUNK_MS): Promise<Listening> {
  const stream = await microphone();
  const clearAudio = hooks.audio?.(stream);
  let stopped = false;
  let cancelled = false;
  let recorder: MediaRecorder | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue = Promise.resolve();
  const release = () => { clearTimeout(timer); clearAudio?.(); stream.getTracks().forEach(track => track.stop()); };
  const fail = (message: string) => {
    stopped = true;
    cancelled = true;
    if (recorder?.state === 'recording') recorder.stop();
    release();
    hooks.error(message);
  };
  const transcribe = async (piece: Blob) => {
    if (cancelled || !piece.size) return;
    hooks.working(true);
    try {
      const audio = await samples(piece);
      const reply = unwrap(await ask({ type: 'transcribe', model, audio }, undefined, [audio.buffer]));
      const text = reply.type === 'text' ? spoken(reply.text) : '';
      if (text && !cancelled) hooks.text(text);
    } catch (error) {
      if (cancelled) return;
      fail(error instanceof Error ? error.message : 'Private voice could not understand the audio. Live listening has ended.');
    } finally { hooks.working(false); }
  };
  const record = () => {
    let r: MediaRecorder;
    try { r = new MediaRecorder(stream); }
    catch (error) { fail(error instanceof Error ? error.message : 'Microphone recording could not start.'); return; }
    recorder = r;
    r.addEventListener('error', () => fail('Microphone recording failed. Live listening has ended.'));
    const parts: Blob[] = [];
    r.addEventListener('dataavailable', event => { if (event.data.size) parts.push(event.data); });
    r.addEventListener('stop', () => {
      const piece = new Blob(parts, { type: r.mimeType });
      parts.length = 0;
      if (!stopped) record();
      else release();
      queue = queue.then(() => transcribe(piece));
      if (stopped) void queue.then(() => { if (!cancelled) hooks.ended(); });
    });
    try { r.start(); }
    catch (error) { fail(error instanceof Error ? error.message : 'Microphone recording could not start.'); return; }
    timer = setTimeout(() => { if (r.state === 'recording') r.stop(); }, chunkMs);
  };
  record();
  return {
    stop: () => { if (stopped) return; stopped = true; if (recorder?.state === 'recording') recorder.stop(); release(); },
    cancel: () => { stopped = true; cancelled = true; if (recorder?.state === 'recording') recorder.stop(); release(); },
  };
}