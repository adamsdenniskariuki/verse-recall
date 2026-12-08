import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createProvider, editions, passages, passageKey, personalPassage, localProvider, translationName, type VerseInput } from '../src/content';
import { activeIndices, bankCorrect, compareRecall, finish, hint, nextStage, placeToken, shuffled, startRun, words } from '../src/engine';
import { dueReviews, freshState, LEGACY_STORAGE_KEY, loadState, saveState, STORAGE_KEY, updatePreferences, validState, type StoragePort } from '../src/store';
import { makePersonal, MAX_JSON_BYTES } from '../src/personal';
import { confirmImport, exportBackup, parseImport, planImport } from '../src/transfer';
import { createHash } from 'node:crypto';
import { ACCENTS, choose, FONTS, type SavedState } from '../src/store';
import { accentTokens, base, contrast, over, themeCss } from '../src/theme';
import { BIBLE_MANIFEST_SHA256, BIBLE_SNAPSHOT, KJV_MANIFEST_SHA256, KJV_SNAPSHOT } from '../src/bible-version';
import { BIBLE_TRANSLATIONS, loadBibleEdition, loadBibleManifest, resolveBibleSelection, selectedBiblePassages, snapshotFor, validBibleSelection, type BibleSelection, type BibleTranslation } from '../src/bible-catalog';

const p = passages[0];
const memory = (): StoragePort & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); } };
};

test('official source fidelity', () => {
  const receipts = JSON.parse(readFileSync(new URL('../sources/official-verses.json', import.meta.url), 'utf8')) as Record<string, { text: string; url: string }>;
  assert.equal(passages.length, 9);
  assert.equal(new Set(passages.map(passageKey)).size, 9);
  assert.equal(new Set(passages.map(p => p.id)).size, 3);
  // KJV starters are checked against the shipped KJV chapter files in the catalogue test.
  for (const passage of passages.filter(p => p.translation !== 'kjv')) {
    assert.equal(passage.text.replace(/\s+/gu, ' '), receipts[passageKey(passage)].text);
    assert.equal(passage.source, receipts[passageKey(passage)].url);
    assert.notEqual(passage.translation, 'personal');
    if (passage.translation !== 'personal') assert.equal(passage.edition, editions[passage.translation].edition);
    assert.ok(passage.mapping.scheme && passage.mapping.verses.length);
  }
  assert.deepEqual(localProvider.list('bsb', 'NT').map(p => p.reference), ['John 14:27']);
  assert.equal(localProvider.list('webbe', 'both').length, 3);
});

test('recall normalization', () => {
  assert.equal(compareRecall('Don’t let your heart be troubled.', "  DON'T \nlet YOUR heart be troubled ").exact, true);
  assert.equal(compareRecall('Don’t be afraid.', "'Don't be afraid.'").exact, true);
  assert.equal(compareRecall('Do not be afraid.', 'Do be not afraid').exact, false);
  assert.equal(compareRecall('I have hidden', '').correct, 0);
});

test('recall alignment feedback', () => {
  const result = compareRecall('I have hidden your word', 'I had hidden word extra');
  assert.equal(result.exact, false);
  assert.equal(result.correct, 3);
  assert.deepEqual(result.differences.filter(d => d.kind !== 'correct'), [
    { kind: 'incorrect', expected: 'have', actual: 'had' },
    { kind: 'missing', expected: 'your' },
    { kind: 'extra', actual: 'extra' },
  ]);
});

test('bank interchangeability and placement', () => {
  let run = { ...startRun(p), stage: 'arrange' as const };
  const tokens = words(p.text);
  run.slots = tokens.map((_, i) => i);
  [run.slots[0], run.slots[9]] = [run.slots[9], run.slots[0]];
  assert.equal(bankCorrect(p, run), true);
  run.slots[2] = null;
  assert.equal(bankCorrect(p, run), false);
  assert.equal(placeToken(p, run, 4, 2), run, 'cannot reuse a token');
  const placed = placeToken(p, run, 2, 2);
  assert.equal(bankCorrect(p, placed), true);
  assert.equal(run.slots[2], null, 'placement does not mutate input');
  assert.equal(placeToken(p, run, 200, 2), run);
  for (const random of [() => 0, () => .9999]) {
    const order = shuffled(12, random);
    assert.equal(new Set(order).size, 12);
    assert.notDeepEqual(order, Array.from({ length: 12 }, (_, i) => i));
  }
});

test('learning stages and recorded hints', () => {
  let run = startRun(p);
  run = nextStage(p, run);
  assert.equal(run.stage, 'fill');
  assert.equal(nextStage(p, run).stage, 'fill');
  run = hint(p, run);
  assert.equal(run.hints, 1);
  assert.equal(run.slots[activeIndices(p, 'fill')[0]], activeIndices(p, 'fill')[0]);
  for (const i of activeIndices(p, 'fill')) run.slots[i] = i;
  run = nextStage(p, run);
  assert.equal(run.stage, 'arrange');
  assert.ok(run.slots.every(i => i === null));
  run.slots = words(p.text).map((_, i) => i);
  run = nextStage(p, run);
  assert.equal(run.stage, 'recall');
  assert.equal(run.bankCompleted, true);
  const revealed = hint(p, run);
  assert.equal(revealed.exposed, true);
  assert.equal(revealed.hints, 2);
});

test('honest recall scheduling', () => {
  const now = 1_000_000;
  const run = { ...startRun(p, 'review'), answer: p.text };
  const first = finish(p, run, undefined, now);
  assert.equal(first.lastResult, 'unaided');
  assert.equal(first.due, now + 86_400_000);
  const second = finish(p, run, first, now);
  assert.equal(second.due, now + 3 * 86_400_000);
  assert.equal(second.unaided, 2);
  const assisted = finish(p, { ...run, hints: 1 }, second, now);
  assert.equal(assisted.lastResult, 'assisted');
  assert.equal(assisted.unaided, 2);
  assert.equal(assisted.streak, 0);
  assert.equal(assisted.due, now + 600_000);
  assert.equal(finish(p, { ...run, exposed: true }, undefined, now).unaided, 0);
  assert.equal(finish(p, { ...run, answer: 'wrong' }, first, now).lastResult, 'practice');
  assert.notEqual(passageKey(p), passageKey({ ...p, translation: 'bsb' }));
  assert.notEqual(passageKey(p), passageKey({ ...p, edition: 'new-edition' }));
});

test('save validation and recovery', async () => {
  const store = memory();
  const state = freshState();
  state.run = startRun(p);
  assert.equal(saveState(store, state), null);
  assert.deepEqual((await loadState(store)).state, state);
  for (const value of [
    { ...state, version: 3 },
    { ...state, preferences: { ...state.preferences, colour: 'purple' } },
    { ...state, run: { ...state.run, order: [0, 0] } },
    { ...state, run: { ...state.run, hints: -1 } },
    { ...state, run: { ...state.run, key: 'unknown' } },
    { ...state, progress: { unknown: {} } },
  ]) assert.equal(validState(value), false);
  const progress = finish(p, startRun(p, 'review'), undefined, 100);
  assert.equal(validState({ ...state, progress: { [progress.key]: { ...progress, due: Number.MAX_SAFE_INTEGER } } }), false);
  store.setItem(STORAGE_KEY, '{"broken":');
  assert.ok((await loadState(store)).error);
  assert.equal(store.getItem(STORAGE_KEY), '{"broken":');
  const failing: StoragePort = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('full'); } };
  assert.ok((await loadState(failing)).error);
  assert.match(saveState(failing, state)!, /Saving is unavailable/);
});

test('preferences preserve exercise and persist', async () => {
  const store = memory();
  let state = freshState();
  state.run = { ...startRun(p, 'review'), answer: 'I have hidden' };
  const original = structuredClone(state.run);
  for (const preset of ['calm', 'study', 'focus'] as const) {
    for (const colour of ['light', 'dark', 'system'] as const) {
      state = updatePreferences(state, { preset, colour, translation: 'bsb', filter: 'NT' });
      assert.deepEqual(state.run, original);
      assert.equal(saveState(store, state), null);
      assert.deepEqual((await loadState(store)).state, state);
    }
  }
});

test('review queue survives content filters', () => {
  let state = freshState();
  const first = finish(p, { ...startRun(p, 'review'), answer: 'incomplete' }, undefined, 100);
  state.progress[first.key] = first;
  state = updatePreferences(state, { translation: 'bsb', filter: 'NT' });
  assert.equal(dueReviews(state, first.due - 1).length, 0);
  assert.deepEqual(dueReviews(state, first.due), [first]);
  assert.equal(state.progress[passageKey(passages[3])], undefined);
});

const sample: VerseInput = {
  reference: 'Practice sample 1', text: 'Keep these original words close.',
  translationLabel: 'Original practice text', edition: 'Personal edition 1', testament: 'NT',
};
const bulk = (verses: unknown[]) => JSON.stringify({ format: 'wordkeep-verses', version: 1, verses });

test('legacy saves migrate without overwriting originals', async () => {
  const storage = memory();
  const progress = finish(p, { ...startRun(p, 'review'), answer: p.text }, undefined, 1000);
  const legacy = {
    version: 1, preferences: { translation: 'webbe', filter: 'OT', preset: 'study', colour: 'dark' },
    progress: { [progress.key]: progress }, run: { ...startRun(p, 'review'), answer: 'I have hidden', hints: 1, exposed: true },
  };
  const raw = JSON.stringify(legacy);
  storage.setItem(LEGACY_STORAGE_KEY, raw);
  const loaded = await loadState(storage);
  assert.equal(loaded.error, null);
  assert.equal(loaded.migrated, true);
  assert.equal(loaded.state.version, 2);
  assert.equal(loaded.state.preferences.accent, 'teal');
  assert.equal(loaded.state.preferences.font, 'serif');
  assert.deepEqual(loaded.state.preferences.chosen, ['preset', 'colour']);
  assert.deepEqual(loaded.appearance, { accent: 'purple', font: 'mono' });
  assert.deepEqual(loaded.state.run, legacy.run);
  assert.deepEqual(loaded.state.progress, legacy.progress);
  assert.equal(saveState(storage, loaded.state), null);
  assert.equal(storage.getItem(LEGACY_STORAGE_KEY), raw);
  storage.setItem(STORAGE_KEY, '{bad v2');
  assert.ok((await loadState(storage)).error, 'never fall back silently to a legacy save');
  assert.equal(storage.getItem(STORAGE_KEY), '{bad v2');
});

test('personal content identity and playable filters', async () => {
  const verse = await makePersonal(sample);
  const same = await makePersonal(sample, verse.id);
  assert.deepEqual(same, verse);
  const changed = await makePersonal({ ...sample, edition: 'Personal edition 2' }, verse.id);
  assert.notEqual(verse.revision, changed.revision);
  const source = personalPassage(verse);
  const provider = createProvider([verse]);
  assert.equal(provider.list('personal', 'OT').length, 0);
  assert.equal(provider.list('personal', 'NT')[0].text, sample.text);
  assert.equal(provider.list('webbe', 'both').length, 3);
  assert.equal(provider.get(passageKey(source))?.personal?.id, verse.id);
  let run = nextStage(source, startRun(source));
  assert.equal(run.stage, 'fill');
  for (const i of activeIndices(source, 'fill')) run.slots[i] = i;
  run = nextStage(source, run);
  assert.equal(run.stage, 'arrange');
  run.slots = words(source.text).map((_, i) => i);
  run = nextStage(source, run);
  assert.equal(run.stage, 'recall');
  run.answer = source.text;
  assert.equal(finish(source, run, undefined, 100).unaided, 1);
});

test('backup round trip restores complete state', async () => {
  const state = freshState();
  const verse = await makePersonal(sample);
  const source = personalPassage(verse);
  state.personal = [verse];
  state.preferences = { ...state.preferences, translation: 'personal', font: 'mono', accent: 'neutral', colour: 'dark', preset: 'focus' };
  state.run = { ...startRun(source), stage: 'fill', hints: 2 };
  state.run.slots[2] = 2;
  const progress = finish(source, { ...startRun(source, 'review'), answer: source.text }, undefined, 100);
  state.progress[progress.key] = progress;
  const raw = exportBackup(state, new Date('2026-09-21T00:00:00Z'));
  const incoming = await parseImport(raw);
  const empty = freshState();
  const plan = planImport(empty, incoming);
  assert.equal(empty.personal.length, 0, 'preview is read-only');
  assert.deepEqual(confirmImport(empty, plan), state);
  assert.equal(exportBackup(confirmImport(empty, plan), new Date('2026-09-21T00:00:00Z')), raw);
});

test('content updates reset only matching progress', async () => {
  const current = freshState();
  const verse = await makePersonal(sample);
  current.personal = [verse];
  const source = personalPassage(verse);
  current.run = startRun(source, 'review');
  const old = finish(source, { ...current.run, answer: source.text }, undefined, 100);
  const unrelated = finish(p, { ...startRun(p, 'review'), answer: p.text }, undefined, 100);
  current.progress = { [old.key]: old, [unrelated.key]: unrelated };
  const before = JSON.stringify(current);
  const change = await parseImport(bulk([{ ...sample, id: verse.id, text: 'Keep these revised words close.' }]));
  const plan = planImport(current, change);
  assert.equal(plan.updated, 1);
  assert.equal(plan.next.run, null);
  assert.equal(plan.next.progress[old.key], undefined);
  assert.deepEqual(plan.next.progress[unrelated.key], unrelated);
  assert.equal(plan.next.personal[0].id, verse.id);
  assert.notEqual(plan.next.personal[0].revision, verse.revision);
  assert.equal(JSON.stringify(current), before);
  const stale = updatePreferences(current, { font: 'aptos' });
  assert.throws(() => confirmImport(stale, plan), /changed after this preview/);
});

test('untrusted JSON is rejected atomically', async () => {
  const state = freshState();
  state.personal = [await makePersonal(sample)];
  const forged = JSON.parse(exportBackup(state));
  forged.state.personal[0].text = 'This text was tampered with.';
  await assert.rejects(parseImport(JSON.stringify(forged)), /validation failed/);
  const storage = memory();
  storage.setItem(STORAGE_KEY, JSON.stringify(forged.state));
  assert.ok((await loadState(storage)).error);
  assert.equal(storage.getItem(STORAGE_KEY), JSON.stringify(forged.state));
  const impossible = JSON.parse(exportBackup(state));
  impossible.state.run = startRun(personalPassage(state.personal[0]));
  impossible.state.run.slots[0] = 0;
  await assert.rejects(parseImport(JSON.stringify(impossible)), /validation failed/);
  impossible.state.run.slots[0] = null;
  impossible.state.run.mode = 'review';
  await assert.rejects(parseImport(JSON.stringify(impossible)), /validation failed/);
  for (const raw of [
    '{"__proto__":{"polluted":true},"format":"wordkeep-verses","version":1,"verses":[]}',
    '{"format":"wordkeep-verses","version":1,"verses":[{"constructor":{}}]}',
    '{broken', 'x'.repeat(MAX_JSON_BYTES + 1),
    bulk([]), bulk(Array.from({ length: 101 }, () => sample)),
    bulk([{ ...sample, text: ' ' }]),
    bulk([{ ...sample, text: 'word '.repeat(121) }]),
    bulk([{ ...sample, reference: 'x'.repeat(121) }]),
    bulk([{ ...sample, id: '__proto__' }]),
    bulk([{ ...sample, unexpected: true }]),
    bulk([sample, { ...sample, testament: 'unknown' }]),
  ]) await assert.rejects(parseImport(raw));
  assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);
  const full = freshState();
  full.personal = await Promise.all(Array.from({ length: 100 }, (_, i) => makePersonal({ ...sample, reference: `Sample ${i}` })));
  const before = JSON.stringify(full);
  const extra = await parseImport(bulk([sample]));
  assert.throws(() => planImport(full, extra), /limit/);
  assert.equal(JSON.stringify(full), before);
});

test('backup conflicts keep local data by default', async () => {
  const current = freshState();
  current.run = { ...startRun(p, 'review'), answer: 'current draft' };
  const localProgress = finish(p, { ...current.run, answer: p.text }, undefined, 100);
  current.progress[localProgress.key] = localProgress;
  const backup = structuredClone(current);
  backup.run!.answer = 'backup draft';
  backup.preferences.colour = 'dark';
  backup.progress[localProgress.key] = finish(p, { ...backup.run!, answer: 'incomplete' }, localProgress, 200);
  const incoming = await parseImport(exportBackup(backup));
  const keep = planImport(current, incoming, { preferences: false, replaceProgressAndSession: false });
  assert.deepEqual(keep.next, current);
  const replace = planImport(current, incoming, { preferences: true, replaceProgressAndSession: true });
  assert.deepEqual(replace.next, backup);
  assert.equal(replace.progressReplaced, 1);
  assert.equal(replace.next.progress[localProgress.key].attempts, 2, 'never add device counters together');
});

test('duplicate content remaps backup session safely', async () => {
  const current = freshState();
  const localVerse = await makePersonal(sample);
  current.personal = [localVerse];
  const backup = freshState();
  const remoteVerse = await makePersonal(sample);
  assert.notEqual(remoteVerse.id, localVerse.id);
  backup.personal = [remoteVerse];
  const remotePassage = personalPassage(remoteVerse);
  backup.run = { ...startRun(remotePassage, 'review'), answer: 'draft to resume' };
  const progress = finish(remotePassage, { ...backup.run, answer: remotePassage.text }, undefined, 100);
  backup.progress[progress.key] = progress;
  const incoming = await parseImport(exportBackup(backup));
  const plan = planImport(current, incoming);
  assert.equal(plan.added, 0);
  assert.equal(plan.duplicates, 1);
  const key = passageKey(personalPassage(localVerse));
  assert.equal(plan.next.run?.key, key);
  assert.equal(plan.next.progress[key].unaided, 1);
  assert.equal(plan.next.personal[0].id, localVerse.id);
  const again = planImport(plan.next, incoming);
  assert.equal(again.next.personal.length, 1);
  assert.equal(again.next.progress[key].attempts, 1);
});

test('short personal passages stay playable', async () => {
  for (const text of ['Remember.', 'Keep close.']) {
    const source = personalPassage(await makePersonal({ ...sample, text }));
    let run = nextStage(source, startRun(source));
    assert.equal(run.stage, 'fill');
    assert.deepEqual(activeIndices(source, 'fill'), [0]);
    run.slots[0] = 0;
    run = nextStage(source, run);
    assert.equal(run.stage, 'arrange');
    run.slots = words(text).map((_, i) => i);
    run = nextStage(source, run);
    assert.equal(run.stage, 'recall');
    assert.equal(finish(source, { ...run, answer: text }, undefined, 100).unaided, 1);
  }
});

test('font defaults preserve saved choices', async () => {
  assert.equal(freshState().preferences.font, 'serif');
  const storage = memory();
  for (const font of FONTS) {
    const state = updatePreferences(freshState(), { font });
    state.run = { ...startRun(p, 'review'), answer: 'Keep my draft' };
    assert.equal(saveState(storage, state), null);
    assert.deepEqual((await loadState(storage)).state, state);
  }
});

test('accent defaults preserve saved choices', async () => {
  assert.equal(freshState().preferences.accent, 'teal');
  const storage = memory();
  for (const accent of ACCENTS) {
    const state = updatePreferences(freshState(), { accent });
    state.run = { ...startRun(p, 'review'), answer: 'Keep my answer', hints: 1, exposed: true };
    assert.equal(saveState(storage, state), null);
    assert.deepEqual((await loadState(storage)).state, state);
  }
});

test('unflagged appearance moves to new defaults while explicit choices stay', async () => {
  const storage = memory();
  const old = freshState() as SavedState & { preferences: Record<string, unknown> };
  delete old.preferences.chosen;
  old.preferences = { ...old.preferences, accent: 'purple', font: 'mono' };
  storage.setItem(STORAGE_KEY, JSON.stringify(old));
  let loaded = await loadState(storage);
  assert.equal(loaded.error, null);
  assert.equal(loaded.migrated, true);
  assert.deepEqual(loaded.appearance, { accent: 'purple', font: 'mono' });
  assert.equal(loaded.state.preferences.accent, 'teal');
  assert.equal(loaded.state.preferences.font, 'serif');
  assert.deepEqual(loaded.state.preferences.chosen, []);
  assert.equal(saveState(storage, loaded.state), null);
  loaded = await loadState(storage);
  assert.equal(loaded.migrated, false, 'a flagged save is not migrated again');
  assert.equal(loaded.appearance, null);

  storage.setItem(STORAGE_KEY, JSON.stringify({ ...old, preferences: { ...old.preferences, accent: 'rose', font: 'segoe', colour: 'dark' } }));
  loaded = await loadState(storage);
  assert.equal(loaded.appearance, null, 'nothing was replaced');
  assert.equal(loaded.state.preferences.accent, 'rose');
  assert.equal(loaded.state.preferences.font, 'segoe');
  assert.deepEqual(loaded.state.preferences.chosen, ['colour', 'accent', 'font']);

  const kept = choose(loaded.state, { font: 'mono' });
  assert.deepEqual(kept.preferences.chosen, ['colour', 'accent', 'font']);
  assert.deepEqual(choose(freshState(), { accent: 'purple' }).preferences.chosen, ['accent']);
  assert.equal(validState({ ...kept, preferences: { ...kept.preferences, chosen: ['font', 'font'] } }), false);
  assert.equal(validState({ ...kept, preferences: { ...kept.preferences, chosen: ['translation'] } }), false);
});

test('old backups without appearance flags migrate on import', async () => {
  const state = freshState() as SavedState & { preferences: Record<string, unknown> };
  delete state.preferences.chosen;
  state.preferences = { ...state.preferences, accent: 'purple', font: 'calibri' };
  const raw = JSON.stringify({ format: 'wordkeep-backup', version: 2, exportedAt: '2026-01-01T00:00:00.000Z', state });
  const incoming = await parseImport(raw);
  assert.equal(incoming.kind, 'backup');
  const restored = confirmImport(freshState(), planImport(freshState(), incoming));
  assert.equal(restored.preferences.accent, 'teal');
  assert.equal(restored.preferences.font, 'calibri');
  assert.deepEqual(restored.preferences.chosen, ['font']);
});

test('every theme meets WCAG AA contrast', () => {
  const failures: string[] = [];
  const need = (label: string, ratio: number, min: number) => { if (ratio < min) failures.push(`${label} ${ratio.toFixed(2)} < ${min}`); };
  for (const mode of ['light', 'dark'] as const) {
    const b = base[mode];
    const grounds = ['--cp-bg', '--cp-bg-elevated', '--cp-surface', '--cp-surface-soft'];
    for (const ground of grounds) {
      for (const text of ['--cp-text', '--cp-text-muted', '--cp-text-soft', '--cp-link']) need(`${mode} ${text} on ${ground}`, contrast(b[text], b[ground]), 4.5);
      need(`${mode} border-strong on ${ground}`, contrast(b['--cp-border-strong'], b[ground]), 3);
      for (const state of ['--cp-success', '--cp-danger']) need(`${mode} ${state} on ${ground}`, contrast(b[state], b[ground]), 3);
    }
    for (const accent of ACCENTS) {
      const t = accentTokens(mode, accent);
      const label = `${mode} ${accent}`;
      need(`${label} fg on accent`, contrast(t['--cp-accent-fg'], t['--cp-accent']), 4.5);
      need(`${label} fg on hover`, contrast(t['--cp-accent-fg'], t['--cp-accent-hover']), 4.5);
      for (const ground of grounds) {
        need(`${label} accent on ${ground}`, contrast(t['--cp-accent'], b[ground]), 4.5);
        need(`${label} focus on ${ground}`, contrast(t['--cp-focus'], b[ground]), 3);
        const soft = t['--cp-accent-soft'].startsWith('#') ? t['--cp-accent-soft'] : null;
        const tinted = soft ?? over(t['--cp-accent'], mode === 'light' ? 0.08 : 0.14, b[ground]);
        need(`${label} accent on soft over ${ground}`, contrast(t['--cp-accent'], tinted), 4.5);
        need(`${label} text on soft over ${ground}`, contrast(b['--cp-text'], tinted), 4.5);
      }
    }
  }
  assert.deepEqual(failures, []);
});

test('first-paint tokens match the default theme', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const blockFor = (selector: string) => {
    const start = html.indexOf(`${selector} {`);
    assert.ok(start >= 0, selector);
    return Object.fromEntries([...html.slice(start, html.indexOf('}', start)).matchAll(/(--cp-[\w-]+|color-scheme):\s*([^;]+);/gu)].map(m => [m[1], m[2].trim()]));
  };
  const defaults = freshState().preferences;
  assert.deepEqual(blockFor(':root'), { ...base.light, ...accentTokens('light', defaults.accent) });
  assert.deepEqual(blockFor('html[data-theme="dark"]'), { ...base.dark, ...accentTokens('dark', defaults.accent) });
  assert.match(themeCss(), /html\[data-font="serif"\] \{\n {2}--font-ui: "Segoe UI"/u);
});

async function withBibleFiles(action: () => Promise<void>, corruptPath = ''): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const path = String(input);
    assert.ok(path.startsWith(`/bibles/${BIBLE_SNAPSHOT}/`) || path.startsWith(`/bibles/${KJV_SNAPSHOT}/`), 'only versioned same-origin catalogue requests');
    const bytes = readFileSync(new URL(`../public${path}`, import.meta.url));
    if (corruptPath && path.endsWith(corruptPath)) {
      const altered = JSON.parse(bytes.toString());
      altered.verses['1'] = 'Altered official verse text.';
      return new Response(JSON.stringify(altered));
    }
    return new Response(new Uint8Array(bytes));
  };
  try { await action(); } finally { globalThis.fetch = originalFetch; }
}
const selection = (translation: BibleTranslation, book: string, chapter: number, start: number, end = start): BibleSelection =>
  ({ snapshot: snapshotFor(translation), translation, book, chapter, start, end });

test('official catalogue covers both Testaments with exact source words', async () => {
  for (const [snapshot, hash] of [[BIBLE_SNAPSHOT, BIBLE_MANIFEST_SHA256], [KJV_SNAPSHOT, KJV_MANIFEST_SHA256]]) {
    const bytes = readFileSync(new URL(`../public/bibles/${snapshot}/manifest.json`, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash);
  }
  await withBibleFiles(async () => {
    assert.deepEqual(Object.keys((await loadBibleManifest()).translations), ['webbe', 'bsb'], 'the published v1 snapshot is unchanged');
    assert.deepEqual(Object.keys((await loadBibleManifest(KJV_SNAPSHOT)).translations), ['kjv']);
    await assert.rejects(loadBibleManifest('v0-unknown'), /Unsupported Bible edition/);
    for (const translation of BIBLE_TRANSLATIONS) {
      const root = new URL(`../public/bibles/${snapshotFor(translation)}/`, import.meta.url);
      const books = (await loadBibleEdition(translation)).books;
      assert.equal(books.length, 66);
      assert.equal(books.filter(b => b.testament === 'OT').length, 39);
      assert.equal(books.filter(b => b.testament === 'NT').length, 27);
      assert.equal(books.reduce((sum, b) => sum + b.chapters.length, 0), 1189);
      for (const book of books) for (const chapter of book.chapters) {
        const raw = readFileSync(new URL(chapter.path, root));
        assert.equal(createHash('sha256').update(raw).digest('hex'), chapter.sha256);
        const body = JSON.parse(raw.toString()) as { verses: Record<string, string> };
        assert.deepEqual(Object.entries(body.verses).filter(([, text]) => text.length > 0).map(([v]) => Number(v)), chapter.verses);
        if (translation === 'kjv') assert.ok(Object.values(body.verses).every(text => !/[[\]\u00b6]/u.test(text)), `${chapter.path} has no editorial marks`);
      }
    }
    const expectations = [
      ['webbe', 'ISA', 40, 31, 'but those who wait for the LORD will renew their strength. They will mount up with wings like eagles. They will run, and not be weary. They will walk, and not faint.'],
      ['webbe', 'JOH', 3, 16, 'For God so loved the world, that he gave his only born Son, that whoever believes in him should not perish, but have eternal life.'],
      ['bsb', 'ISA', 40, 31, 'But those who wait upon the LORD will renew their strength; they will mount up with wings like eagles; they will run and not grow weary, they will walk and not faint.'],
      ['bsb', 'JOH', 3, 16, 'For God so loved the world that He gave His one and only Son, that everyone who believes in Him shall not perish but have eternal life.'],
      ['kjv', 'ISA', 40, 31, 'But they that wait upon the LORD shall renew their strength; they shall mount up with wings as eagles; they shall run, and not be weary; and they shall walk, and not faint.'],
      ['kjv', 'JOH', 3, 16, 'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.'],
    ] as const;
    for (const [translation, book, chapter, verse, text] of expectations) {
      const p = await resolveBibleSelection(selection(translation, book, chapter, verse));
      assert.equal(p.text, text);
      assert.equal(p.translation, translation);
      assert.equal(p.testament, book === 'ISA' ? 'OT' : 'NT');
      assert.ok(p.catalogue?.sourceSha256);
    }
    for (const starter of passages.filter(p => p.translation === 'kjv')) {
      const p = await resolveBibleSelection(selection('kjv', starter.mapping.book, starter.mapping.chapter, starter.mapping.verses[0]));
      assert.equal(starter.text, p.text, `${starter.reference} KJV starter matches the shipped chapter`);
      assert.equal(p.mapping.scheme, 'eng-kjv-vpl');
    }
  });
});

test('KJV is the default and kept apart from the original WEB British/BSB snapshot', () => {
  assert.equal(freshState().preferences.translation, 'kjv');
  assert.ok(validBibleSelection(selection('kjv', 'JOH', 3, 16)));
  assert.equal(validBibleSelection({ ...selection('kjv', 'JOH', 3, 16), snapshot: BIBLE_SNAPSHOT }), false);
  assert.equal(validBibleSelection({ ...selection('webbe', 'JOH', 3, 16), snapshot: KJV_SNAPSHOT }), false);
  assert.ok(validBibleSelection({ snapshot: 'v1-f2c898218cdde2ad07b1', translation: 'bsb', book: 'JOH', chapter: 3, start: 16, end: 16 }), 'existing saved selections keep loading');
  const state = freshState();
  state.preferences.translation = 'kjv';
  assert.ok(validState(state));
  assert.equal(localProvider.list('kjv', 'both').length, 3);
  assert.equal(validState({ ...state, preferences: { ...state.preferences, translation: 'niv' } }), false);
});

test('translation defaults preserve saved choices, exercises and backup identities', async () => {
  for (const translation of ['webbe', 'bsb', 'kjv', 'personal'] as const) {
    const state = updatePreferences(freshState(), { translation });
    state.run = { ...startRun(p, 'review'), answer: 'Keep my original words' };
    state.progress[passageKey(p)] = finish(p, state.run, undefined, 100);
    const storage = memory();
    assert.equal(saveState(storage, state), null);
    assert.deepEqual((await loadState(storage)).state, state);
    const incoming = await parseImport(exportBackup(state));
    assert.equal(incoming.kind, 'backup');
    if (incoming.kind === 'backup') assert.deepEqual(incoming.state, state);
  }
  const state = freshState();
  state.run = startRun(p);
  const { translation: _, ...unset } = state.preferences;
  const missing = { ...state, preferences: unset };
  const storage = memory();
  storage.setItem(STORAGE_KEY, JSON.stringify(missing));
  const loaded = await loadState(storage);
  assert.equal(loaded.error, null);
  assert.equal(loaded.migrated, true);
  assert.equal(loaded.state.preferences.translation, 'kjv');
  assert.deepEqual(loaded.state.run, state.run);
  const imported = await parseImport(JSON.stringify({ format: 'wordkeep-backup', version: 2, exportedAt: new Date(0).toISOString(), state: missing }));
  if (imported.kind !== 'backup') assert.fail('Expected a backup');
  assert.equal(imported.state.preferences.translation, 'kjv');
  assert.deepEqual(imported.state.run, state.run);
  const legacy = memory();
  legacy.setItem(LEGACY_STORAGE_KEY, JSON.stringify({ version: 1, preferences: { filter: 'both', preset: 'calm', colour: 'system' }, progress: {}, run: null }));
  const migrated = await loadState(legacy);
  assert.equal(migrated.error, null);
  assert.equal(migrated.state.preferences.translation, 'kjv');
  storage.setItem(STORAGE_KEY, JSON.stringify({ ...state, preferences: { ...state.preferences, translation: null } }));
  assert.ok((await loadState(storage)).error, 'an invalid value is not mistaken for an unset choice');
});

test('personal translation labels remain unverified and never inherit the Bible default', async () => {
  const verse = await makePersonal({ reference: 'John 3:16', text: 'My own practice text.', translationLabel: 'My notes', edition: 'Original', testament: 'NT' });
  assert.equal(translationName(personalPassage(verse)), 'My notes (personal, unverified)');
  assert.equal(translationName({ ...personalPassage(verse), personal: undefined }), 'Version unknown (personal, unverified)');
});

test('official selections restore and transfer without trusting imported text', async () => {
  await withBibleFiles(async () => {
    const state = freshState();
    state.official = [selection('webbe', 'ISA', 40, 31), selection('bsb', 'JOH', 3, 16)];
    for (const s of state.official) await resolveBibleSelection(s);
    const p = selectedBiblePassages(state.official)[0];
    state.run = { ...startRun(p, 'review'), answer: 'preserve my answer' };
    const progress = finish(p, { ...state.run, answer: p.text }, undefined, 100);
    state.progress[progress.key] = progress;
    const store = memory();
    assert.equal(saveState(store, state), null);
    assert.deepEqual((await loadState(store)).state, state);
    const raw = exportBackup(state);
    assert.equal(raw.includes(p.text), false, 'official text is not trusted from backup payloads');
    const incoming = await parseImport(raw);
    const empty = freshState();
    assert.deepEqual(confirmImport(empty, planImport(empty, incoming)), state);
    const same = planImport(state, incoming);
    assert.equal(same.next.official!.length, 2);
    assert.equal(same.next.progress[progress.key].attempts, 1);
    const fake = JSON.parse(raw);
    fake.state.official[0].text = 'arbitrary imported text';
    await assert.rejects(parseImport(JSON.stringify(fake)), /Invalid official Bible/);
    delete fake.state.official[0].text;
    fake.state.official[0].snapshot = 'unavailable-edition';
    await assert.rejects(parseImport(JSON.stringify(fake)), /Invalid official Bible/);
  });
});

test('Bible loading validates assets and rejects unsupported ranges', async () => {
  await withBibleFiles(async () => {
    await assert.rejects(resolveBibleSelection(selection('bsb', 'GEN', 1, 1, 31)), /exceeds the exercise limit/);
    await assert.rejects(resolveBibleSelection(selection('bsb', 'ACT', 8, 37)), /no text in this edition/);
    await assert.rejects(resolveBibleSelection(selection('webbe', 'XXX', 1, 1)), /Book not found/);
    await assert.rejects(resolveBibleSelection(selection('webbe', 'GEN', 99, 1)), /chapter is not/);
  });
  await withBibleFiles(async () => {
    await assert.rejects(resolveBibleSelection(selection('webbe', 'EXO', 2, 1)), /source validation failed/);
  }, 'webbe/EXO-2.json');
  const fetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => { throw new Error('offline'); };
    await assert.rejects(resolveBibleSelection(selection('webbe', 'LEV', 2, 1)), /Check your connection/);
  } finally { globalThis.fetch = fetch; }
  await withBibleFiles(async () => {
    assert.ok((await resolveBibleSelection(selection('webbe', 'EXO', 2, 1))).text);
  });
});

test('concurrent Bible loads share requests and retry failures', async () => {
  const originalFetch = globalThis.fetch;
  const requests = new Map<string, number>();
  globalThis.fetch = async input => {
    const path = String(input);
    requests.set(path, (requests.get(path) ?? 0) + 1);
    await new Promise(resolve => setTimeout(resolve, 30));
    if (path.endsWith('webbe/NUM-3.json') && requests.get(path) === 1) return new Response('Temporarily unavailable', { status: 503 });
    return new Response(new Uint8Array(readFileSync(new URL(`../public${path}`, import.meta.url))));
  };
  try {
    const results = await Promise.all([
      resolveBibleSelection(selection('webbe', 'NUM', 2, 1)),
      resolveBibleSelection(selection('webbe', 'NUM', 2, 2)),
      resolveBibleSelection(selection('webbe', 'NUM', 2, 1)),
    ]);
    assert.ok(results.every(p => p.text.length > 0));
    assert.equal(requests.get(`/bibles/${BIBLE_SNAPSHOT}/webbe/NUM-2.json`), 1);
    assert.ok([...requests.values()].every(count => count === 1));
    const failed = await Promise.allSettled([
      resolveBibleSelection(selection('webbe', 'NUM', 3, 1)),
      resolveBibleSelection(selection('webbe', 'NUM', 3, 2)),
    ]);
    assert.ok(failed.every(result => result.status === 'rejected'));
    assert.equal(requests.get(`/bibles/${BIBLE_SNAPSHOT}/webbe/NUM-3.json`), 1);
    assert.ok((await resolveBibleSelection(selection('webbe', 'NUM', 3, 1))).text);
    assert.equal(requests.get(`/bibles/${BIBLE_SNAPSHOT}/webbe/NUM-3.json`), 2);
  } finally { globalThis.fetch = originalFetch; }
});

test('every memory plan verse resolves in both verified editions with manifest names', async () => {
  const { dailyPool, planProgress, plans, planSelection, planTranslation, planVerseKey, verseOfTheDay } = await import('../src/plans');
  assert.deepEqual(plans.map(p => p.id), ['foundations', 'psalm-23', 'romans-road', 'beatitudes', 'lords-prayer', 'fruit-of-the-spirit', 'armour-of-god', 'peace', 'promises', 'year']);
  assert.equal(plans.find(p => p.id === 'year')!.verses.length, 52);
  assert.equal(new Set(plans.map(p => p.id)).size, plans.length);
  await withBibleFiles(async () => {
    for (const plan of plans) {
      assert.ok(plan.title && plan.summary && plan.cadence && plan.verses.length > 0, plan.id);
      assert.equal(new Set(plan.verses.map(v => `${v.book} ${v.chapter}:${v.start}-${v.end}`)).size, plan.verses.length, `${plan.id} has no duplicates`);
      for (const verse of plan.verses) for (const translation of BIBLE_TRANSLATIONS) {
        const book = (await loadBibleEdition(translation)).books.find(b => b.id === verse.book)!;
        assert.ok(verse.reference.startsWith(`${book.name} ${verse.chapter}:`), verse.reference);
        const p = await resolveBibleSelection(planSelection(verse, translation));
        assert.equal(p.reference, verse.reference);
        assert.equal(passageKey(p), planVerseKey(verse, translation));
        assert.ok(p.text.length <= 2000 && p.text.trim().split(/\s+/u).length <= 120, `${verse.reference} fits the exercise limit`);
      }
    }
  });
  assert.equal(planTranslation('bsb'), 'bsb');
  assert.equal(planTranslation('kjv'), 'kjv');
  assert.equal(planTranslation('webbe'), 'webbe');
  assert.equal(planTranslation('personal'), 'kjv');
  assert.equal(planTranslation('web'), 'kjv');
  const foundations = plans[0];
  const empty = planProgress(foundations, 'webbe', {});
  assert.deepEqual(empty, { total: 10, started: 0, kept: 0, next: 0 });
  const key = planVerseKey(foundations.verses[0], 'webbe');
  const practised = { [key]: { key, attempts: 1, unaided: 0, streak: 0, due: 0, bankCompleted: false, lastPractised: 0, lastResult: 'assisted' as const } };
  assert.deepEqual(planProgress(foundations, 'webbe', practised), { total: 10, started: 1, kept: 0, next: 0 });
  const kept = { [key]: { ...practised[key], unaided: 1, lastResult: 'unaided' as const } };
  assert.deepEqual(planProgress(foundations, 'webbe', kept), { total: 10, started: 1, kept: 1, next: 1 });
  assert.deepEqual(planProgress(foundations, 'bsb', kept), { total: 10, started: 0, kept: 0, next: 0 }, 'progress stays per edition');
  assert.ok(dailyPool.length >= 60);
  assert.ok(dailyPool.every(v => v.end - v.start < 3));
  const morning = verseOfTheDay(new Date(2026, 2, 1, 0, 5));
  assert.equal(verseOfTheDay(new Date(2026, 2, 1, 23, 55)), morning, 'one verse for the whole local day');
  assert.notEqual(verseOfTheDay(new Date(2026, 2, 2, 9)), morning, 'neighbouring days differ');
  const year = new Set(Array.from({ length: dailyPool.length }, (_, day) => verseOfTheDay(new Date(2026, 0, 1 + day))));
  assert.equal(year.size, dailyPool.length, 'the pool is visited fully before repeating');
});

test('the library accepts up to the official selection limit', async () => {
  const { MAX_OFFICIAL } = await import('../src/bible-catalog');
  assert.equal(MAX_OFFICIAL, 300);
  const state = freshState();
  state.official = Array.from({ length: MAX_OFFICIAL }, (_, i) => selection('webbe', 'PSA', 119, i % 176 + 1, i % 176 + 1)).map((s, i) => i < 176 ? s : { ...s, translation: 'bsb' as const });
  assert.equal(new Set(state.official.map(s => `${s.translation}${s.start}`)).size, MAX_OFFICIAL);
  await withBibleFiles(async () => { for (const s of state.official!) await resolveBibleSelection(s); });
  assert.ok(validState(state));
  assert.equal(validState({ ...state, official: [...state.official, selection('webbe', 'PSA', 23, 1)] }), false);
});

test('streaks, freezes and XP follow local days gently', async () => {
  const { BADGES, earnedBadges, freshJourney, localDay, MAX_FREEZES, mergeJourney, recordPractice, streakNow, xpFor } = await import('../src/journey');
  const at = (day: number, hour = 9) => new Date(2026, 0, day, hour).getTime();
  const result = (lastResult: 'unaided' | 'assisted' | 'practice') =>
    ({ key: 'k', attempts: 1, unaided: lastResult === 'unaided' ? 1 : 0, streak: 0, bankCompleted: false, lastResult, lastPractised: 0, due: 0 });
  assert.deepEqual([xpFor(result('practice')), xpFor(result('assisted')), xpFor(result('unaided'))], [10, 15, 25]);
  let step = recordPractice(undefined, result('practice'), at(1));
  assert.deepEqual(step.journey, { xp: 10, current: 1, best: 1, lastDay: localDay(at(1)), freezes: 0 });
  assert.deepEqual(step.reward, { xp: 10, streak: 1, frozen: 0, earnedFreeze: false });
  step = recordPractice(step.journey, result('unaided'), at(1, 23));
  assert.equal(step.journey.current, 1, 'a second practice on the same day keeps the count');
  assert.equal(step.journey.xp, 35);
  for (let day = 2; day <= 7; day++) step = recordPractice(step.journey, result('assisted'), at(day));
  assert.equal(step.journey.current, 7);
  assert.equal(step.reward.earnedFreeze, true, 'seven days earn a freeze');
  assert.equal(step.journey.freezes, 1);
  assert.equal(streakNow(step.journey, at(9)), 7, 'a freeze holds one quiet day');
  assert.equal(streakNow(step.journey, at(10)), 0, 'two quiet days need two freezes');
  assert.equal(streakNow(undefined, at(1)), 0);
  step = recordPractice(step.journey, result('practice'), at(9));
  assert.deepEqual([step.journey.current, step.journey.freezes, step.reward.frozen], [8, 0, 1]);
  step = recordPractice(step.journey, result('practice'), at(12));
  assert.deepEqual([step.journey.current, step.journey.best, step.reward.frozen], [1, 8, 0], 'an uncovered gap begins again');
  const lastDay = step.journey.lastDay;
  step = recordPractice(step.journey, result('practice'), at(5));
  assert.equal(step.journey.lastDay, lastDay, 'a clock moved backwards does not rewind the rhythm');
  let long = freshJourney();
  for (let day = 1; day <= 28; day++) long = recordPractice(long, result('practice'), at(day)).journey;
  assert.equal(long.freezes, MAX_FREEZES, 'freezes are capped');
  assert.equal(long.current, 28);
  const older = { xp: 900, current: 2, best: 30, lastDay: 100, freezes: 1 };
  const newer = { xp: 40, current: 3, best: 3, lastDay: 120, freezes: 0 };
  assert.deepEqual(mergeJourney(older, newer), { xp: 900, current: 3, best: 30, lastDay: 120, freezes: 0 });
  assert.deepEqual(mergeJourney(undefined, newer), newer);
  assert.equal(mergeJourney(undefined, undefined), undefined);
  assert.equal(BADGES.length, new Set(BADGES.map(b => b.id)).size);
  assert.deepEqual(earnedBadges({ progress: {} }), []);
  const kept = { [passageKey(p)]: { ...result('unaided'), key: passageKey(p) } };
  assert.deepEqual(earnedBadges({ progress: kept, journey: { ...older, best: 7, xp: 10 } }), ['first-step', 'kept-close', 'three-days', 'seven-days']);
  assert.ok(earnedBadges({ progress: {}, journey: { ...older, best: 30, xp: 1000 } }).includes('faithful'));
});

test('journey and first-letter hints validate, save and travel in backups', async () => {
  const { firstLetters, letterHint } = await import('../src/engine');
  assert.equal(firstLetters('For God so loved the world, that he gave'), 'F G s l t w, t h g');
  assert.equal(firstLetters('“Don’t be afraid; 2 sparrows!'), '“D b a; 2 s!');
  const read = startRun(p);
  assert.equal(letterHint(read), read, 'letters only help during recall');
  const recall = letterHint(startRun(p, 'review'));
  assert.deepEqual([recall.letters, recall.hints], [true, 1]);
  assert.equal(letterHint(recall), recall, 'showing letters is counted once');
  assert.equal(finish(p, { ...recall, answer: p.text }, undefined, 0).lastResult, 'assisted');
  const state = freshState();
  state.run = recall;
  assert.equal(validState(state), true);
  assert.equal(validState({ ...state, run: { ...recall, hints: 0 } }), false);
  assert.equal(validState({ ...state, run: { ...recall, letters: false } }), false);
  const journey = { xp: 120, current: 3, best: 5, lastDay: 20_500, freezes: 1 };
  assert.equal(validState({ ...state, journey }), true);
  for (const bad of [{ ...journey, current: 6 }, { ...journey, freezes: 3 }, { ...journey, lastDay: null }, { ...journey, xp: -1 }, { ...journey, extra: 1 }, null]) {
    assert.equal(validState({ ...state, journey: bad }), false, JSON.stringify(bad));
  }
  assert.equal(validState({ ...freshState(), journey: { xp: 0, current: 0, best: 0, lastDay: null, freezes: 0 } }), true);
  const store = memory();
  const saved = { ...state, journey };
  assert.equal(saveState(store, saved), null);
  assert.deepEqual((await loadState(store)).state, saved);
  const raw = exportBackup(saved, new Date('2026-09-21T00:00:00Z'));
  const incoming = await parseImport(raw);
  assert.deepEqual(planImport(freshState(), incoming).next.journey, journey);
  const local = { ...freshState(), journey: { xp: 400, current: 1, best: 9, lastDay: 20_400, freezes: 0 } };
  assert.deepEqual(planImport(local, incoming).next.journey, { ...journey, xp: 400, best: 9 });
  assert.equal(Object.hasOwn(planImport(freshState(), await parseImport(exportBackup(freshState()))).next, 'journey'), false);
});test('open in links reach Bible Gateway without storing other translations', async () => {
  const { DEFAULT_OPEN_IN, gatewayUrl, OPEN_IN, openInLinks } = await import('../src/open-in');
  assert.deepEqual([...OPEN_IN], ['NKJV', 'AMP', 'MSG', 'NLT', 'ESV']);
  assert.equal(gatewayUrl('John 3:16', 'NKJV'), 'https://www.biblegateway.com/passage/?search=John%203%3A16&version=NKJV');
  assert.equal(gatewayUrl('Psalm 23:1–6', 'ESV'), 'https://www.biblegateway.com/passage/?search=Psalm%2023%3A1-6&version=ESV');
  assert.equal(gatewayUrl('1 Corinthians 13:4', 'MSG'), 'https://www.biblegateway.com/passage/?search=1%20Corinthians%2013%3A4&version=MSG');
  const html = openInLinks('John 3:16', 'NLT');
  const links = [...html.matchAll(/<a href="([^"]+)" target="_blank" rel="noopener noreferrer"/gu)].map(m => m[1].replaceAll('&amp;', '&'));
  assert.deepEqual(links.map(url => new URL(url).searchParams.get('version')), ['NLT', 'NKJV', 'AMP', 'MSG', 'ESV']);
  assert.ok(links.every(url => url.startsWith('https://www.biblegateway.com/passage/?search=John%203%3A16&')));
  assert.equal(openInLinks('John 3:16').indexOf(`version=${DEFAULT_OPEN_IN}`) < openInLinks('John 3:16').indexOf('version=AMP'), true);
  const state = freshState();
  assert.equal(Object.hasOwn(state.preferences, 'openIn'), false, 'older saves without the setting stay valid');
  assert.ok(validState(state));
  const chosen = updatePreferences(state, { openIn: 'MSG' });
  assert.ok(validState(chosen));
  assert.equal(validState({ ...chosen, preferences: { ...chosen.preferences, openIn: 'NIV' } }), false);
  const raw = exportBackup(chosen, new Date('2026-10-27T00:00:00Z'));
  assert.equal(JSON.parse(raw).state.preferences.openIn, 'MSG');
  assert.equal(confirmImport(freshState(), planImport(freshState(), await parseImport(raw))).preferences.openIn, 'MSG');
});
test('progress for every starter fits beside a full personal library', async () => {
  const full = freshState();
  full.personal = await Promise.all(Array.from({ length: 100 }, (_, i) => makePersonal({ ...sample, reference: `Sample ${i}` })));
  const all = [...passages, ...full.personal.map(personalPassage)];
  for (const passage of all) {
    const progress = finish(passage, { ...startRun(passage, 'review'), answer: passage.text }, undefined, 100);
    full.progress[progress.key] = progress;
  }
  assert.equal(Object.keys(full.progress).length, 100 + passages.length);
  assert.ok(validState(full));
});
