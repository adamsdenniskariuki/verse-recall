// Live mode for Find a verse: listens continuously and lists verses that are quoted or referenced.
// Audio is never stored. The speech engines and detector load only when live mode starts.
import { loadBibleEdition, readBibleChapter } from './bible-catalog';
import { meaningHits } from './find-meaning';
import { privateModel, privateSize, stopVoice, type VoiceHost } from './find-voice';
import type { LiveDetector } from './live/detect';
import { ui, type LiveItem } from './ui';
import type { Listening, LiveHooks } from './voice/voice';
import { clock, liveList, relatedList } from './views/find';
import { showWaveform } from './voice/waveform';

export type LiveHost = VoiceHost;

/** Live mode stops itself after 90 minutes, so a forgotten tab does not keep listening. */
export const LIVE_LIMIT_MS = 90 * 60_000;

let session: Listening | null = null;
let ticker: ReturnType<typeof setInterval> | undefined;
let run = 0;
let relatedRun = 0;

/** Discards pending suggestions, for example when their display translation changes. */
export function clearRelated(): void {
  relatedRun++;
  ui.find.live.suggestions = [];
  ui.find.live.relatedStatus = '';
}

const focus = (selector: string) => document.querySelector<HTMLElement>(selector)?.focus();
const setText = (selector: string, text: string) => { const node = document.querySelector(selector); if (node) node.textContent = text; };

/** Stops listening at once, for example when leaving Find or changing the voice setting. The list is kept. */
export function stopLive(): void {
  run++;
  relatedRun++;
  clearInterval(ticker);
  session?.cancel();
  session = null;
  ui.find.live.phase = 'off';
  if (!ui.find.live.suggestions.length) ui.find.live.relatedStatus = '';
}

function finish(host: LiveHost, message: string, error = false): void {
  const live = ui.find.live;
  if (live.phase === 'off') return;
  run++;
  relatedRun++;
  clearInterval(ticker);
  session = null;
  live.phase = 'off';
  if (!live.suggestions.length) live.relatedStatus = '';
  host.render();
  host.status(message, error);
  focus('[data-action="live-start"]');
}
const summary = () => {
  const n = ui.find.live.detections.length;
  return `Live listening stopped. ${n ? `${n} verse${n === 1 ? '' : 's'} heard.` : 'No verses were heard.'}`;
};

/** Updates the list in place, so the Stop button keeps focus and the page does not jump. */
function showList(): void {
  const list = document.querySelector('#live-list');
  if (list) list.outerHTML = liveList();
}

function showRelated(): void {
  const list = document.querySelector('#live-related-results');
  if (list) list.outerHTML = relatedList();
}

/** Reuses normal search, but never saves sermon transcripts or calls a suggestion a quotation. */
async function suggest(segment: string, at: number, mine: number, latest: number): Promise<void> {
  const live = ui.find.live;
  const translation = ui.find.translation;
  const current = () => mine === run && latest === relatedRun && live.related;
  if (!current()) return;
  live.suggestions = [];
  live.relatedStatus = 'Finding related verses for the latest completed speech…';
  showRelated();
  try {
    const search = await import('./search/find');
    let warning = '';
    const meaning = await meaningHits(segment, () => undefined, message => { warning = message; });
    if (!current()) return;
    const found = (await search.search(segment, translation, meaning)).slice(0, 3);
    const shown = await search.show(found, translation);
    if (!current()) return;
    live.suggestions = found.flatMap((f, i) => shown[i].parts.length ? [{ found: f, shown: shown[i], translation, heard: segment.slice(-200), at }] : []);
    live.relatedStatus = warning || (live.suggestions.length
      ? 'Suggestions for the latest completed speech. These are not detected quotations.'
      : 'No related verses with available text matched the latest completed speech.');
    showRelated();
  } catch (error) {
    if (!current()) return;
    live.relatedStatus = error instanceof Error ? error.message : 'Related verses could not load. Check your connection and try again.';
    showRelated();
  }
}

async function begin(host: LiveHost): Promise<void> {
  const live = ui.find.live;
  const model = privateModel();
  const mine = ++run;
  live.phase = 'starting';
  host.render();
  host.status('Starting live listening…');
  let voice: typeof import('./voice/voice');
  let detector: LiveDetector;
  let names: Map<string, string>;
  try {
    const [runtime, detect, load] = await Promise.all([import('./voice/voice'), import('./live/detect'), import('./search/load')]);
    voice = runtime;
    const index = await load.loadKeywordIndex();
    detector = new detect.LiveDetector(index, (['webbe', 'bsb', 'kjv'] as const).map(t => (book: string, chapter: number) => readBibleChapter(t, book, chapter)));
    names = new Map((await loadBibleEdition(ui.find.translation)).books.map(b => [b.id, b.name]));
  } catch {
    if (mine === run) finish(host, 'Live listening could not load. Check your connection and try again.', true);
    return;
  }
  if (mine !== run) return;
  let pending = Promise.resolve();
  let relatedPending = Promise.resolve();
  const seconds = () => Math.floor((Date.now() - live.started) / 1000);
  const hooks: LiveHooks = {
    audio: stream => mine === run ? showWaveform(stream) : () => undefined,
    text: segment => {
      if (mine !== run || !segment.trim()) return;
      const at = seconds();
      const latest = ++relatedRun;
      setText('#live-heard', `Heard: “${segment}”`);
      pending = pending.then(async () => {
        if (mine !== run) return;
        const found = await detector.add(segment, at);
        if (mine !== run) return;
        for (const d of found) {
          const end = d.end && d.end !== d.verse ? `–${d.end}` : '';
          const item: LiveItem = { ...d, reference: `${names.get(d.book) ?? d.book} ${d.chapter}:${d.verse}${end}` };
          live.detections.push(item);
          showList();
          host.status(`Heard ${item.reference} (${d.how === 'quote' ? 'quoted' : 'referenced'}).`);
        }
      }).catch(error => {
        if (mine === run) host.status(error instanceof Error ? error.message : 'This piece of speech could not be checked for verses. Listening continues.', true);
      });
      if (live.related) relatedPending = relatedPending.then(() => suggest(segment, at, mine, latest));
    },
    interim: text => { if (mine === run && text) setText('#live-heard', `Hearing: “${text}”`); },
    working: busy => { if (mine === run) setText('#live-working', busy ? 'Turning speech into text on this device…' : ''); },
    error: message => { if (mine === run) finish(host, `${message} ${summary()}`, true); },
    ended: () => { if (mine === run) void pending.then(() => finish(host, summary())); },
  };
  try {
    const started = model ? await voice.livePrivately(model, hooks) : voice.liveWithBrowser(hooks);
    if (mine !== run) { started.cancel(); return; }
    session = started;
  } catch (error) {
    if (mine === run) finish(host, error instanceof Error ? error.message : 'Live listening could not start. Please try again.', true);
    return;
  }
  live.phase = 'on';
  live.started = Date.now();
  ticker = setInterval(() => {
    const elapsed = Date.now() - live.started;
    setText('#live-time', clock(elapsed));
    if (elapsed >= LIVE_LIMIT_MS) stop(host, 'Live listening stopped after 90 minutes.');
  }, 1000);
  host.render();
  host.status(model
    ? 'Live listening on this device. Verses that are quoted or referenced will appear below.'
    : 'Live listening with the browser speech service. Verses that are quoted or referenced will appear below.');
  focus('[data-action="live-stop"]');
}

function stop(host: LiveHost, reason = ''): void {
  const live = ui.find.live;
  if (live.phase !== 'on' && live.phase !== 'starting') return;
  clearInterval(ticker);
  const current = session;
  if (!current) { run++; return finish(host, reason || summary()); }
  live.phase = 'stopping';
  // Private voice still turns the last piece of audio into text; `ended` reports once it is done.
  current.stop();
  host.render();
  if (!privateModel()) return;
  setText('#live-working', 'Finishing the last few seconds…');
  if (reason) host.status(reason);
}

async function start(host: LiveHost, agreed: boolean): Promise<void> {
  const live = ui.find.live;
  if (live.phase === 'on' || live.phase === 'starting' || live.phase === 'stopping') return;
  const mine = ++run;
  live.phase = 'starting';
  host.render();
  let voice: typeof import('./voice/voice');
  try { voice = await import('./voice/voice'); }
  catch { if (mine === run) finish(host, 'Live listening could not load. Check your connection, or type instead.', true); return; }
  if (mine !== run) return;
  const model = privateModel();
  if (!model) {
    if (!voice.browserSpeechSupported()) return finish(host, 'This browser has no speech service. Choose private voice in Settings to listen live on this device.', true);
    if (!agreed) {
      live.phase = 'consent';
      host.render();
      host.status('Live listening uses your browser’s speech service. Read the note, then start or cancel.');
      return focus('[data-action="live-agree"]');
    }
  } else {
    if (!voice.privateVoiceSupported()) return finish(host, 'Private voice is not supported in this browser. Choose the browser speech service in Settings.', true);
    let downloaded = false;
    try { downloaded = await voice.privateDownloaded(model); }
    catch (error) { if (mine === run) finish(host, error instanceof Error ? error.message : 'Private voice could not start.', true); return; }
    if (mine !== run) return;
    ui.find.voice.downloaded = downloaded;
    if (!downloaded) {
      live.phase = 'off';
      ui.find.voice.phase = 'consent';
      host.render();
      host.status(`Live listening on this device needs private voice, a one-time download of about ${privateSize(model)}. Download it, then start live listening again.`);
      return focus('[data-action="voice-download"]');
    }
  }
  stopVoice();
  return begin(host);
}

export async function liveAction(action: string, host: LiveHost): Promise<void> {
  const live = ui.find.live;
  switch (action) {
    case 'live-start': return start(host, false);
    case 'live-agree': return start(host, true);
    case 'live-cancel':
      live.phase = 'off';
      host.render();
      host.status('Live listening was not started.');
      return focus('[data-action="live-start"]');
    case 'live-stop': return stop(host);
    case 'live-clear':
      live.detections = [];
      clearRelated();
      host.render();
      host.status('The list of heard verses was cleared.');
      return focus('[data-action="live-start"]');
    case 'live-related':
      live.related = !live.related;
      clearRelated();
      host.render();
      host.status(live.related
        ? 'Related suggestions are on for the next completed speech. They are not quotations. Meaning search is used only if already downloaded.'
        : 'Related suggestions are off. Quoted and referenced verse detection is unchanged.');
      return focus('[data-action="live-related"]');
  }
}

/** Shows the full verse for a detection in the search results. */
export function showDetection(index: number, host: LiveHost): void {
  const item = ui.find.live.detections[index];
  if (item) host.search(item.reference.replace('–', '-'));
}
