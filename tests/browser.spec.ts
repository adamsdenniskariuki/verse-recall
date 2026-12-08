import { expect, test, type Page } from '@playwright/test';
import { passages, passageKey, personalPassage } from '../src/content';
import { freshState, STORAGE_KEY } from '../src/store';
import { finish, firstLetters, startRun } from '../src/engine';
import { localDay } from '../src/journey';
import { makePersonal } from '../src/personal';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { loadIndex } from './search-helpers';

async function preferences(page: Page) {
  if (!await page.locator('#preferences-dialog').isVisible()) await page.locator('#open-preferences').click();
}
async function closePreferences(page: Page) {
  await page.locator('[data-dialog-action="close"]').click();
}
async function solveBank(page: Page) {
  // Match positions through public DOM controls, never call the game engine.
  const ids = await page.locator('[data-slot]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-slot')!));
  for (const id of ids) {
    await page.locator(`[data-slot="${id}"]`).click();
    await page.locator(`[data-token="${id}"]`).click();
  }
  await page.locator('[data-action="check-bank"]').click();
}

test('nine playable passages and separate progress', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('./');
  for (const passage of passages) {
    await preferences(page);
    await page.locator('#translation').selectOption(passage.translation);
    await closePreferences(page);
    await page.locator('[data-start]').filter({ hasText: 'Practise' }).filter({ visible: true }).first().waitFor();
    await page.locator(`.verse-card [data-start="${passageKey(passage)}"]`).click();
    await expect(page.locator('blockquote')).toHaveText(passage.text);
    await page.locator('[data-action="next"]').click();
    await page.locator('[data-action="check-bank"]').click();
    await expect(page.locator('#feedback')).toContainText('Not quite yet');
    await solveBank(page);
    await expect(page.locator('.steps [aria-current]')).toContainText('Arrange');
    await solveBank(page);
    await expect(page.locator('#answer')).toBeVisible();
    await page.locator('#answer').fill(passage.text.toUpperCase().replace(/[’]/gu, "'"));
    await page.reload();
    await expect(page.locator('#answer')).toHaveValue(passage.text.toUpperCase().replace(/[’]/gu, "'"));
    await page.locator('[data-action="check-recall"]').click();
    await expect(page.locator('.results .lead')).toHaveText('An exact, unaided recall.');
    await expect(page.locator('.result-stats')).toContainText('Complete');
    await page.locator('.results [data-nav="today"]').click();
  }
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
  expect(Object.keys(saved.progress)).toHaveLength(9);
  expect(Object.values(saved.progress).every((value: unknown) => (value as { unaided: number }).unaided === 1)).toBe(true);
  expect(errors).toEqual([]);
});

test('theme preferences preserve typed recall', async ({ page }) => {
  const state = freshState();
  state.run = startRun(passages[0], 'review');
  await page.addInitScript(({ key, value }) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, { key: STORAGE_KEY, value: JSON.stringify(state) });
  await page.goto('./');
  await page.locator('#answer').fill('I have hidden your word');
  await preferences(page);
  for (const preset of ['calm', 'study', 'focus']) {
    for (const colour of ['light', 'dark', 'system']) {
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.locator('#preset').selectOption(preset);
      await page.locator('#colour').selectOption(colour);
      await expect(page.locator('html')).toHaveAttribute('data-preset', preset);
      await expect(page.locator('html')).toHaveAttribute('data-theme', colour === 'system' ? 'dark' : colour);
      await expect(page.locator('#answer')).toHaveValue('I have hidden your word');
    }
  }
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-preset', 'focus');
  await expect(page.locator('#answer')).toHaveValue('I have hidden your word');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await preferences(page);
  await page.locator('#translation').selectOption('bsb');
  await page.locator('#filter').selectOption('NT');
  await expect(page.locator('.practice-top .pill')).toContainText('WEB British');
  await expect(page.locator('#answer')).toHaveValue('I have hidden your word');
});

test('main navigation puts Find second in visual and keyboard order at every width', async ({ page }) => {
  await page.goto('./');
  await page.locator('.tour.invite [data-action="tour-end"]').click();
  const views = ['today', 'find', 'plans', 'library', 'review', 'progress'];
  for (const width of [360, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const buttons = page.locator('nav[aria-label="Main"] button');
    await expect(buttons).toHaveText(['Today', 'Find', 'Plans', 'Library', 'Review', 'Progress']);
    const positions = await buttons.evaluateAll(nodes => nodes.map(node => {
      const rect = node.getBoundingClientRect();
      return { x: rect.x, y: rect.y };
    }));
    expect(positions.map(p => p.x)).toEqual([...positions.map(p => p.x)].sort((a, b) => a - b));
    expect(new Set(positions.map(p => p.y)).size).toBe(1);
    await buttons.first().focus();
    for (const view of views.slice(1)) {
      await page.keyboard.press('Tab');
      await expect(page.locator(`nav [data-nav="${view}"]`)).toBeFocused();
    }
    await buttons.first().focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page.locator('nav [data-nav="find"]')).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('#page-title')).toHaveText('What do you remember?');
    await expect(page.locator('#find-query')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (width !== 768) await page.screenshot({ path: `verification/find-after-${width}.png`, fullPage: true });
  }
});

test('responsive layouts and accessible targets', async ({ page }) => {
  await page.goto('./');
  for (const viewport of [{ width: 360, height: 800 }, { width: 768, height: 1024 }, { width: 1440, height: 1000 }]) {
    await page.setViewportSize(viewport);
    for (const preset of ['calm', 'study', 'focus']) {
      for (const colour of ['light', 'dark']) {
        await preferences(page);
        await page.locator('#preset').selectOption(preset);
        await page.locator('#colour').selectOption(colour);
        await closePreferences(page);
        const layout = await page.evaluate(() => ({
          overflow: document.documentElement.scrollWidth > innerWidth,
          short: [...document.querySelectorAll('button, select, summary')].filter(node => {
            const r = node.getBoundingClientRect();
            return r.width > 0 && r.height < 44;
          }).length,
        }));
        expect(layout.overflow).toBe(false);
        expect(layout.short).toBe(0);
        await page.screenshot({ path: `verification/${preset}-${colour}-${viewport.width}.png`, fullPage: true });
      }
    }
  }
  await page.setViewportSize({ width: 360, height: 800 });
  await page.locator(`.verse-card [data-start="${passageKey(passages.find(p => p.translation === 'kjv' && p.id === 'day-and-night')!)}"]`).click();
  await page.locator('[data-action="next"]').click();
  await solveBank(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'verification/phone-arrange.png', fullPage: true });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await page.locator('main .primary').evaluate(node => getComputedStyle(node).animationName)).toBe('none');
});

test('save corruption and write errors are visible', async ({ page }) => {
  await page.addInitScript(key => { localStorage.setItem(key, '{"broken":'); }, STORAGE_KEY);
  await page.goto('./');
  await expect(page.getByRole('alert')).toContainText('has not been overwritten');
  await page.locator('.hero [data-start]').click();
  expect(await page.evaluate(key => localStorage.getItem(key), STORAGE_KEY)).toBe('{"broken":');
  await page.locator('[data-action="retry-save"]').click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('Quota exceeded', 'QuotaExceededError'); }; });
  await page.locator('[data-action="next"]').click();
  await expect(page.getByRole('alert')).toContainText('Saving is unavailable');
  await expect(page.locator('.steps [aria-current]')).toContainText('Fill');
});

test('keyboard drag hints and unfiltered reviews', async ({ page }) => {
  const p = passages[0];
  const state = freshState();
  const progress = finish(p, { ...startRun(p, 'review'), answer: 'partial' }, undefined, Date.now() - 700_000);
  state.progress[progress.key] = progress;
  state.preferences.translation = 'bsb';
  state.preferences.filter = 'NT';
  await page.addInitScript(({ key, value }) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, { key: STORAGE_KEY, value: JSON.stringify(state) });
  await page.goto('./');
  await expect(page.locator('.verse-card')).toHaveCount(1);
  await expect(page.locator('.review-list')).toContainText('Psalm 119:11 · WEB British');
  await page.locator('[data-review]').click();
  await expect(page.locator('#answer')).toBeVisible();
  await page.locator('[data-action="hint"]').click();
  await page.reload();
  await expect(page.locator('.hint-panel')).toContainText('assisted practice');
  await page.locator('#answer').fill(p.text);
  await page.locator('[data-action="check-recall"]').click();
  await expect(page.locator('.results .lead')).toContainText('not unaided mastery');
  await page.locator('.results [data-start]').click();
  await page.locator('[data-action="next"]').click();
  await page.locator('[data-token="2"]').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-slot="2"]')).toContainText('hidden');
  await page.locator('[data-token="6"]').dragTo(page.locator('[data-slot="6"]'));
  await expect(page.locator('[data-slot="6"]')).toContainText('my');
  await page.locator('[data-slot="2"]').click();
  await expect(page.locator('[data-token="2"]')).toBeVisible();
  await page.locator('[data-slot="2"]').evaluate(node => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData('text/plain', '999');
    node.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }));
  });
  await expect(page.locator('#feedback')).toContainText('cannot be placed here');
  await expect(page.locator('[data-slot="2"]')).toContainText('3');
});

test('preferences dialog focus colour font and responsive sheet', async ({ page }) => {
  const seed = freshState();
  seed.run = { ...startRun(passages[0], 'review'), answer: 'A draft to keep' };
  await page.addInitScript(({ key, value }) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, { key: STORAGE_KEY, value: JSON.stringify(seed) });
  await page.goto('./');
  for (const viewport of [{ width: 360, height: 800 }, { width: 768, height: 1024 }, { width: 1440, height: 1000 }]) {
    await page.setViewportSize(viewport);
    await preferences(page);
    await expect(page.getByRole('dialog', { name: 'Preferences' })).toBeVisible();
    await expect(page.locator('[data-dialog-action="close"]')).toBeFocused();
    await page.locator('#colour').selectOption(viewport.width === 768 ? 'dark' : 'light');
    for (const accent of ['neutral', 'rose']) {
      await page.locator('#accent').selectOption(accent);
      await expect(page.locator('html')).toHaveAttribute('data-accent', accent);
      const neutral = await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        return style.getPropertyValue('--cp-accent').trim() === style.getPropertyValue('--cp-text').trim();
      });
      expect(neutral).toBe(accent === 'neutral');
    }
    await page.locator('#accent').selectOption('neutral');
    for (const font of ['serif', 'readable', 'segoe', 'aptos', 'calibri', 'mono']) {
      await page.locator('#font').selectOption(font);
      await expect(page.locator('html')).toHaveAttribute('data-font', font);
    }
    expect(await page.locator('.font-preview').evaluate(node => getComputedStyle(node).fontFamily)).toContain('Consolas');
    await expect(page.locator('#answer')).toHaveValue('A draft to keep');
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.querySelector('#preferences-dialog')!.contains(document.activeElement))).toBe(true);
    }
    const box = await page.locator('#preferences-dialog').boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    expect(box!.height).toBeLessThanOrEqual(viewport.height);
    expect(await page.locator('#preferences-dialog').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: `verification/preferences-${viewport.width}.png`, fullPage: true });
    await page.keyboard.press('Escape');
    await expect(page.locator('#preferences-dialog')).not.toBeVisible();
    await expect(page.locator('#open-preferences')).toBeFocused();
  }
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'neutral');
  await expect(page.locator('html')).toHaveAttribute('data-font', 'mono');
  await expect(page.locator('#answer')).toHaveValue('A draft to keep');
});

test('personal editor plays and safely revises text', async ({ page }) => {
  const reference = 'Sample <img src=x onerror=alert(1)>';
  const text = 'Keep these original words close.';
  await page.goto('./');
  await preferences(page);
  await page.locator('#personal-panel summary').click();
  await page.locator('#verse-reference').fill(reference);
  await page.locator('#verse-translation').fill('Personal <b>notes</b>');
  await page.locator('#verse-edition').fill('First edition');
  await page.locator('#verse-testament').selectOption('NT');
  await page.locator('#verse-text').fill(text);
  await page.getByRole('button', { name: 'Preview verse', exact: true }).click();
  await expect(page.locator('#import-preview')).toContainText('1 new');
  expect(await page.evaluate(key => localStorage.getItem(key), STORAGE_KEY)).toBeNull();
  await page.locator('[data-dialog-action="confirm-import"]').click();
  await expect(page.locator('#dialog-message')).toContainText('saved on this device');
  await closePreferences(page);
  await expect(page.locator('.verse-card')).toHaveCount(1);
  await expect(page.locator('.verse-card h3')).toHaveText(`${reference} · Personal <b>notes</b> (personal, unverified)`);
  await expect(page.locator('img')).toHaveCount(0);
  const stored = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
  const id = stored.personal[0].id;
  await page.locator('.verse-card [data-start]').click();
  await expect(page.locator('.practice-heading')).toContainText('not independently verified');
  await expect(page.locator('blockquote')).toHaveText(text);
  await page.screenshot({ path: 'verification/personal-verse-phone.png', fullPage: true });
  await page.locator('[data-action="next"]').click();
  await solveBank(page);
  await solveBank(page);
  await page.locator('#answer').fill(text);
  await page.locator('[data-action="check-recall"]').click();
  await expect(page.locator('.results .lead')).toHaveText('An exact, unaided recall.');
  await preferences(page);
  await page.locator('#personal-panel summary').click();
  await page.locator('#edit-verse').selectOption(id);
  await page.locator('#verse-text').fill('Keep these revised words close.');
  await page.getByRole('button', { name: 'Preview verse', exact: true }).click();
  await expect(page.locator('#import-preview')).toContainText('previous progress/reviews will be reset');
  await page.locator('[data-dialog-action="cancel-import"]').click();
  expect(await page.evaluate(key => Object.keys(JSON.parse(localStorage.getItem(key)!).progress).length, STORAGE_KEY)).toBe(1);
  await page.getByRole('button', { name: 'Preview verse', exact: true }).click();
  await page.locator('[data-dialog-action="confirm-import"]').click();
  const edited = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
  expect(edited.personal[0].id).toBe(id);
  expect(edited.personal[0].revision).not.toBe(stored.personal[0].revision);
  expect(edited.progress).toEqual({});
  expect(edited.run).toBeNull();
  await page.locator('#translation').selectOption('webbe');
  await closePreferences(page);
  await expect(page.locator('.verse-card')).toHaveCount(3);
});

test('bulk import and private backup transfer round trip', async ({ page, browser }) => {
  const seed = freshState();
  const verse = await makePersonal({
    reference: 'Private practice 1', text: 'Keep these private sample words close.',
    translationLabel: 'Original sample', edition: '1', testament: 'OT',
  });
  seed.personal = [verse];
  const source = personalPassage(verse);
  seed.preferences = { ...seed.preferences, translation: 'personal', accent: 'neutral', font: 'calibri', preset: 'study' };
  seed.run = { ...startRun(source, 'review'), answer: 'Keep these', hints: 1, exposed: true };
  const progress = finish(source, { ...startRun(source, 'review'), answer: source.text }, undefined, 1000);
  seed.progress[progress.key] = progress;
  await page.addInitScript(({ key, value }) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, { key: STORAGE_KEY, value: JSON.stringify(seed) });
  await page.goto('./');
  await preferences(page);
  await page.locator('#transfer-panel summary').click();
  const downloadEvent = page.waitForEvent('download');
  await page.locator('[data-dialog-action="export"]').click();
  const download = await downloadEvent;
  const bytes = await readFile((await download.path())!);
  const other = await browser.newContext({ acceptDownloads: true, viewport: { width: 360, height: 800 } });
  try {
    const dest = await other.newPage();
    await dest.goto(page.url());
    await preferences(dest);
    await dest.locator('#transfer-panel summary').click();
    await dest.locator('#import-file').setInputFiles({ name: 'private-backup.json', mimeType: 'application/json', buffer: bytes });
    await expect(dest.locator('#import-preview')).toContainText('1 new');
    await dest.screenshot({ path: 'verification/import-preview-phone.png', fullPage: true });
    expect(await dest.evaluate(key => localStorage.getItem(key), STORAGE_KEY)).toBeNull();
    await dest.locator('[data-dialog-action="confirm-import"]').click();
    await expect(dest.locator('#dialog-message')).toContainText('saved on this device');
    expect(await dest.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY)).toEqual(seed);
    await closePreferences(dest);
    await expect(dest.locator('#answer')).toHaveValue('Keep these');
    await expect(dest.locator('.hint-panel')).toBeVisible();
    await preferences(dest);
    await dest.locator('#transfer-panel summary').click();
    const malformed = { name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"__proto__":{"polluted":true}}') };
    await dest.locator('#import-file').setInputFiles(malformed);
    await expect(dest.locator('#dialog-message')).toHaveAttribute('role', 'alert');
    expect(await dest.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY)).toEqual(seed);
    const batch = Buffer.from(JSON.stringify({
      format: 'wordkeep-verses', version: 1,
      verses: [{ reference: 'R'.repeat(120), text: 'These are more original sample words.', translationLabel: 'Personal sample', edition: '2', testament: 'NT' }],
    }));
    await dest.locator('#import-file').setInputFiles({ name: 'verses.json', mimeType: 'application/json', buffer: batch });
    await expect(dest.locator('#import-preview')).toContainText('1 new');
    await dest.locator('[data-dialog-action="confirm-import"]').click();
    await expect(dest.locator('#dialog-message')).toContainText('saved on this device');
    const merged = await dest.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
    expect(merged.personal).toHaveLength(2);
    expect(merged.run).toEqual(seed.run);
    expect(merged.progress).toEqual(seed.progress);
    await closePreferences(dest);
    await dest.locator('[data-nav="library"]').click();
    expect(await dest.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await other.close(); }
});

test('default fonts pair serif scripture with a clean interface and honor saved choices', async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('html')).toHaveAttribute('data-font', 'serif');
  const familiesOf = (selector: string) => page.locator(selector).evaluateAll(nodes =>
    nodes.filter(node => node.getClientRects().length > 0 && node.checkVisibility()).flatMap(node =>
      node instanceof HTMLInputElement && node.type === 'file'
        ? [getComputedStyle(node).fontFamily, getComputedStyle(node, '::file-selector-button').fontFamily]
        : [getComputedStyle(node).fontFamily]));
  const assertFonts = async (selector: string, family: string) => {
    const fonts = await familiesOf(selector);
    expect(fonts.length, selector).toBeGreaterThan(0);
    expect(fonts.filter(font => !font.includes(family)), `${selector} uses ${family}`).toEqual([]);
  };
  const ui = 'body, nav, nav button, label, input, select, dialog, summary, .primary, .pill';
  const scripture = 'h1, h2, h3, .verse, .word, .slot, textarea, .font-preview, .hero .lead';
  const assertDefault = async () => { await assertFonts(ui, 'Segoe UI'); await assertFonts(scripture, 'Georgia'); };
  const assertAll = async (family: string) => assertFonts(`${ui}, ${scripture}, p, button`, family);
  await assertDefault();
  await expect(page.locator('.hero .lead')).toHaveText('Joshua 1:8 · KJV');
  await preferences(page);
  await page.locator('#personal-panel summary').click();
  await page.locator('#transfer-panel summary').click();
  await assertDefault();
  await expect(page.locator('.font-preview')).toHaveText('Joshua 1:8 · KJV');
  await page.locator('#font').selectOption('mono');
  await assertAll('Consolas');
  await page.locator('#font').selectOption('serif');
  await closePreferences(page);
  await page.locator('.hero [data-start]').click();
  await assertDefault();
  await page.locator('[data-action="next"]').click();
  await assertDefault();
  await preferences(page);
  await page.locator('#font').selectOption('mono');
  await assertAll('Consolas');
  await page.locator('#font').selectOption('segoe');
  await assertAll('Segoe UI');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-font', 'segoe');
  await expect(page.locator('.steps [aria-current]')).toContainText('Fill');
  await assertAll('Segoe UI');
});

test('refreshed look can be kept or restored for older saves', async ({ page }) => {
  const state = freshState() as ReturnType<typeof freshState> & { preferences: Record<string, unknown> };
  delete state.preferences.chosen;
  state.preferences = { ...state.preferences, accent: 'purple', font: 'mono' };
  state.run = { ...startRun(passages[0], 'review'), answer: 'Still here' };
  await page.addInitScript(({ key, value }) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, { key: STORAGE_KEY, value: JSON.stringify(state) });
  await page.goto('./');
  await expect(page.locator('html')).toHaveAttribute('data-font', 'serif');
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'teal');
  const notice = page.locator('.notice');
  await expect(notice).toContainText('refreshed the look');
  await page.screenshot({ path: 'verification/refreshed-look-notice.png', fullPage: true });
  await page.locator('[data-action="restore-look"]').click();
  await expect(notice).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-font', 'mono');
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'purple');
  await expect(page.locator('#answer')).toHaveValue('Still here');
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).preferences, STORAGE_KEY);
  expect(saved).toMatchObject({ accent: 'purple', font: 'mono', chosen: ['accent', 'font'] });
  await page.reload();
  await expect(page.locator('.notice')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-font', 'mono');
});
test('accent palettes contrast persist and preserve practice', async ({ page }) => {
  const state = freshState();
  state.run = { ...startRun(passages[0], 'review'), answer: 'Keep this answer', hints: 1, exposed: true };
  await page.addInitScript(({ key, value }) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, { key: STORAGE_KEY, value: JSON.stringify(state) });
  await page.goto('./');
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'teal');
  const colors: Record<string, [string, string]> = {
    teal: ['#0f6b66', '#7fd6cc'], amber: ['#8a4b08', '#f0b86a'], rose: ['#b11f4b', '#fd8ea1'], neutral: ['#23211e', '#ece8e1'],
    blue: ['#1d4ed8', '#93c5fd'], green: ['#166534', '#86efac'], purple: ['#6d28d9', '#c4b5fd'],
  };
  const presets = [
    { name: 'calm', width: 360, height: 800 },
    { name: 'study', width: 768, height: 1024 },
    { name: 'focus', width: 1440, height: 1000 },
  ];
  for (const preset of presets) {
    await page.setViewportSize({ width: preset.width, height: preset.height });
    await preferences(page);
    await page.locator('#preset').selectOption(preset.name);
    for (const mode of ['light', 'dark']) {
      await page.locator('#colour').selectOption(mode);
      for (const accent of Object.keys(colors)) {
        await page.locator('#accent').selectOption(accent);
        const metrics = await page.evaluate(() => {
          const root = getComputedStyle(document.documentElement);
          const probe = document.createElement('span');
          probe.style.display = 'none';
          document.body.append(probe);
          const color = (name: string): number[] => {
            probe.style.color = `var(${name})`;
            return getComputedStyle(probe).color.match(/[\d.]+/g)!.map(Number);
          };
          const luminance = (rgb: number[]) => {
            const c = rgb.slice(0, 3).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
            return .2126 * c[0] + .7152 * c[1] + .0722 * c[2];
          };
          const ratio = (a: number[], b: number[]) => {
            const x = luminance(a), y = luminance(b);
            return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
          };
          const accentColor = color('--cp-accent'), foreground = color('--cp-accent-fg');
          const soft = color('--cp-accent-soft'), bg = color('--cp-bg'), surface = color('--cp-surface');
          const composite = (background: number[]) => soft.slice(0, 3).map((c, i) => c * (soft[3] ?? 1) + background[i] * (1 - (soft[3] ?? 1)));
          const result = {
            accent: root.getPropertyValue('--cp-accent').trim(),
            normal: ratio(accentColor, foreground), hover: ratio(color('--cp-accent-hover'), foreground),
            soft: Math.min(ratio(accentColor, composite(bg)), ratio(accentColor, composite(surface))),
            focus: Math.min(ratio(color('--cp-focus'), bg), ratio(color('--cp-focus'), surface)),
            overflow: document.documentElement.scrollWidth > innerWidth,
          };
          probe.remove();
          return result;
        });
        expect(metrics.accent).toBe(colors[accent][mode === 'light' ? 0 : 1]);
        expect(metrics.normal, `${accent} ${mode} normal`).toBeGreaterThanOrEqual(4.5);
        expect(metrics.hover, `${accent} ${mode} hover`).toBeGreaterThanOrEqual(4.5);
        expect(metrics.soft, `${accent} ${mode} soft`).toBeGreaterThanOrEqual(4.5);
        expect(metrics.focus, `${accent} ${mode} focus`).toBeGreaterThanOrEqual(3);
        expect(metrics.overflow).toBe(false);
        await expect(page.locator('#answer')).toHaveValue('Keep this answer');
      }
    }
    await page.screenshot({ path: `verification/accents-${preset.width}.png`, fullPage: true });
    await closePreferences(page);
  }
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'purple');
  await expect(page.locator('#answer')).toHaveValue('Keep this answer');
  await expect(page.locator('.hint-panel')).toBeVisible();
  await preferences(page);
  await page.locator('#accent').selectOption('blue');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'blue');
});

test('focus indicators follow keyboard and pointer input', async ({ page, browser }) => {
  const appearance = async (target: ReturnType<Page['locator']>) => target.evaluate(node => {
    const css = getComputedStyle(node);
    return { width: css.outlineWidth, style: css.outlineStyle, offset: css.outlineOffset, shadow: css.boxShadow, border: css.borderTopWidth };
  });
  const keyboardRing = async (target: ReturnType<Page['locator']>) => {
    await expect(target).toBeFocused();
    const css = await appearance(target);
    expect(css.width).toBe('1px');
    expect(css.style).toBe('solid');
    expect(css.offset).toBe('2px');
    expect(css.shadow).toBe('none');
  };
  const pointerRing = async (target: ReturnType<Page['locator']>) => {
    await expect(target).toBeFocused();
    const css = await appearance(target);
    expect(css.style).toBe('none');
    expect(css.width).toBe('0px');
    expect(css.shadow).toBe('none');
  };
  await page.goto('./');
  for (const [preset, width, height] of [['calm', 360, 800], ['study', 768, 1024], ['focus', 1440, 1000]] as const) {
    await page.setViewportSize({ width, height });
    for (const mode of ['light', 'dark']) {
      for (const accent of ['teal', 'amber', 'purple', 'blue', 'green', 'rose', 'neutral']) {
        await preferences(page);
        await pointerRing(page.locator('[data-dialog-action="close"]'));
        await page.locator('#preset').selectOption(preset);
        await page.locator('#colour').selectOption(mode);
        await page.locator('#accent').selectOption(accent);
        await closePreferences(page);
        await pointerRing(page.locator('#open-preferences'));
        await page.keyboard.press('Shift+Tab');
        await keyboardRing(page.locator('[data-nav="progress"]'));
        await page.keyboard.press('Tab');
        await keyboardRing(page.locator('#open-preferences'));
        await page.keyboard.press('Enter');
        await keyboardRing(page.locator('[data-dialog-action="close"]'));
        await page.keyboard.press('Tab');
        await keyboardRing(page.locator('#translation'));
        await page.keyboard.press('Escape');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
    }
  }
  await preferences(page);
  await page.locator('#personal-panel summary').click();
  const input = page.locator('#verse-reference');
  await input.click();
  await pointerRing(input);
  await page.keyboard.type('Keep this input');
  await keyboardRing(input);
  await expect(input).toHaveValue('Keep this input');
  await closePreferences(page);
  await page.locator('.hero [data-start]').click();
  await page.locator('[data-action="next"]').click();
  await page.locator('[data-slot]').first().click();
  await expect(page.locator('.slot.selected')).toHaveAttribute('aria-pressed', 'true');
  await pointerRing(page.locator('.slot.selected'));
  expect((await appearance(page.locator('.slot.selected'))).border).toBe('1px');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await keyboardRing(page.locator('.slot.selected'));
  await solveBank(page);
  await solveBank(page);
  await page.locator('#answer').click();
  await pointerRing(page.locator('#answer'));
  await page.keyboard.type('Keep the caret and typed answer');
  await keyboardRing(page.locator('#answer'));
  await expect(page.locator('#answer')).toHaveValue('Keep the caret and typed answer');
  await expect(page.locator('footer')).toContainText('Private by design · No account · No tracking');
  const touch = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 360, height: 800 } });
  try {
    const phone = await touch.newPage();
    await phone.goto(page.url());
    await phone.locator('#open-preferences').tap();
    await pointerRing(phone.locator('[data-dialog-action="close"]'));
    await phone.locator('#personal-panel summary').tap();
    await phone.locator('#verse-reference').tap();
    await pointerRing(phone.locator('#verse-reference'));
    await phone.locator('#verse-reference').fill('Touch still works');
    await expect(phone.locator('#verse-reference')).toHaveValue('Touch still works');
    await phone.keyboard.press('Tab');
    await keyboardRing(phone.locator('#verse-testament'));
  } finally { await touch.close(); }
});

test('Verse Recall branding preserves legacy saves and backup formats', async ({ page }) => {
  const seed = freshState();
  seed.run = { ...startRun(passages[0], 'review'), answer: 'Preserve this older saved answer' };
  seed.preferences = { ...seed.preferences, font: 'calibri', accent: 'blue' };
  await page.addInitScript(value => {
    if (!localStorage.getItem('wordkeep.prototype.v2')) localStorage.setItem('wordkeep.prototype.v2', value);
  }, JSON.stringify(seed));
  await page.goto('./');
  await expect(page).toHaveTitle('Verse Recall — Bible Memory');
  await expect(page.getByRole('link', { name: 'Verse Recall home', exact: true })).toBeVisible();
  await expect(page.locator('footer strong')).toHaveText('Verse Recall');
  await expect(page.locator('#answer')).toHaveValue(seed.run.answer);
  await expect(page.locator('footer')).toContainText('Joshua 1:8');
  await preferences(page);
  await page.locator('#transfer-panel summary').click();
  await expect(page.locator('#transfer-panel')).toContainText('open Verse Recall');
  expect(await page.locator('body').textContent()).not.toContain('WordKeep');
  const exported = page.waitForEvent('download');
  await page.locator('[data-dialog-action="export"]').click();
  const backup = await exported;
  expect(backup.suggestedFilename()).toBe('verse-recall-backup.verse-recall.json');
  const raw = await readFile((await backup.path())!);
  expect(JSON.parse(raw.toString())).toMatchObject({ format: 'wordkeep-backup', version: 2, state: seed });
  const templateEvent = page.waitForEvent('download');
  await page.locator('[data-dialog-action="template"]').click();
  const template = await templateEvent;
  expect(template.suggestedFilename()).toBe('verse-recall-verses-template.json');
  expect(JSON.parse(await readFile((await template.path())!, 'utf8')).format).toBe('wordkeep-verses');
  await page.locator('#import-file').setInputFiles({
    name: 'wordkeep-backup.wordkeep.json', mimeType: 'application/json', buffer: raw,
  });
  await expect(page.locator('#import-preview')).toContainText('Review before importing');
  await page.locator('[data-dialog-action="confirm-import"]').click();
  await expect(page.locator('#dialog-message')).toContainText('saved on this device');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('wordkeep.prototype.v2')!))).toEqual(seed);
  await closePreferences(page);
  await page.reload();
  await expect(page.locator('#answer')).toHaveValue(seed.run.answer);
});

test('Bible thought logo adapts without changing accessible branding', async ({ page }) => {
  await page.goto('./');
  const logo = page.locator('.brand-mark svg');
  await expect(logo).toHaveAttribute('viewBox', '0 0 48 48');
  await expect(logo).toHaveAttribute('aria-hidden', 'true');
  await expect(logo).toHaveAttribute('focusable', 'false');
  for (const part of ['book', 'cross', 'thought']) {
    const path = logo.locator(`[data-part="${part}"]`);
    await expect(path).toHaveCount(1);
    const bounds = await path.evaluate(node => {
      const box = (node as SVGGraphicsElement).getBBox();
      return { width: box.width, height: box.height };
    });
    expect(bounds.width).toBeGreaterThan(0);
    expect(bounds.height).toBeGreaterThan(0);
  }
  await expect(logo.locator('circle')).toHaveCount(2);
  await expect(page.getByRole('link', { name: 'Verse Recall home', exact: true })).toBeVisible();
  const previews: { mode: string; background: string; text: string; accent: string }[] = [];
  for (const mode of ['light', 'dark']) {
    for (const accent of ['amber', 'blue', 'green', 'rose', 'neutral', 'purple', 'teal']) {
      await preferences(page);
      await page.locator('#colour').selectOption(mode);
      await page.locator('#accent').selectOption(accent);
      await closePreferences(page);
      const palette = await page.locator('.brand-mark').evaluate(node => {
        const css = getComputedStyle(node);
        const root = getComputedStyle(document.documentElement);
        return {
          color: css.color, stroke: getComputedStyle(node.querySelector('[data-part="book"]')!).stroke,
          expected: root.getPropertyValue('--cp-accent').trim(),
          background: getComputedStyle(document.body).backgroundColor, text: getComputedStyle(document.body).color,
        };
      });
      expect(palette.stroke).toBe(palette.color);
      const expected = await logo.evaluate((node, value) => {
        const probe = document.createElement('span'); probe.style.color = value;
        node.parentElement!.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color;
      }, palette.expected);
      expect(palette.color).toBe(expected);
      if (accent === 'teal') previews.push({ mode, background: palette.background, text: palette.text, accent: palette.color });
    }
    for (const width of [360, 768, 1440]) {
      await page.setViewportSize({ width, height: width === 360 ? 800 : 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const brand = await page.locator('.brand').boundingBox();
      const button = await page.locator('#open-preferences').boundingBox();
      expect(brand!.x + brand!.width).toBeLessThanOrEqual(button!.x);
      await page.screenshot({ path: `verification/verse-recall-logo-${mode}-${width}.png`, fullPage: true });
    }
    for (const size of [24, 36, 48]) {
      await page.locator('.brand-mark').evaluate((node, size) => {
        (node as HTMLElement).style.width = `${size}px`;
        (node as HTMLElement).style.height = `${size}px`;
      }, size);
      const dimensions = await logo.boundingBox();
      expect(dimensions!.width).toBe(size);
      expect(dimensions!.height).toBe(size);
    }
    await page.locator('.brand-mark').evaluate(node => node.removeAttribute('style'));
  }
  await expect(page.locator('.hero .lead')).toHaveText('Joshua 1:8 · KJV');
  await page.setViewportSize({ width: 900, height: 560 });
  await page.evaluate(previews => {
    const svg = document.querySelector('.brand-mark svg')!.outerHTML;
    document.body.replaceChildren();
    for (const preview of previews) {
      const row = document.createElement('section');
      Object.assign(row.style, { background: preview.background, color: preview.text, padding: '24px 32px', height: '280px' });
      const heading = document.createElement('h2');
      heading.textContent = `Verse Recall · ${preview.mode} · original vector mark`;
      row.append(heading);
      const samples = document.createElement('div');
      Object.assign(samples.style, { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '32px' });
      for (const size of [24, 36, 48, 144]) {
        const sample = document.createElement('div');
        sample.style.textAlign = 'center';
        const mark = document.createElement('div');
        Object.assign(mark.style, { width: `${size}px`, height: `${size}px`, color: preview.accent, margin: 'auto' });
        mark.innerHTML = svg;
        const caption = document.createElement('div'); caption.textContent = `${size}px`; caption.style.marginTop = '8px';
        sample.append(mark, caption); samples.append(sample);
      }
      row.append(samples); document.body.append(row);
    }
  }, previews);
  await page.screenshot({ path: 'verification/verse-recall-logo-closeup.png' });
});

async function chooseBibleVerse(page: Page, translation: string, book: string, chapter: string, verse: string) {
  if (!await page.locator('#bible-picker').isVisible()) await page.locator('[data-action="browse-bibles"]').click();
  await page.locator('#bible-translation').selectOption(translation);
  await page.locator('#bible-testament').selectOption('both');
  await page.locator('#bible-book-search').fill(book);
  await page.locator('#bible-chapter').selectOption(chapter);
  await page.locator('#bible-start').selectOption(verse);
  await expect(page.locator('[data-bible-action="add"]')).toBeEnabled();
}

test('Bible picker adds official OT and NT verses and transfers progress', async ({ page, browser }) => {
  const bibleRequests: string[] = [];
  await page.route('**/bibles/**/*.json', async route => {
    await new Promise(resolve => setTimeout(resolve, 80));
    await route.continue();
  });
  page.on('request', request => { if (request.url().includes('/bibles/')) bibleRequests.push(request.url()); });
  await page.goto('./');
  await expect(page.locator('.verse-card')).toHaveCount(3);
  expect(bibleRequests).toEqual([]);
  for (const translation of ['webbe', 'bsb']) {
    await chooseBibleVerse(page, translation, 'Isaiah', '40', '31');
    await expect(page.locator('#bible-preview h3')).toHaveText(`Isaiah 40:31 · ${translation === 'webbe' ? 'WEB British' : 'BSB'}`);
    await expect(page.locator('#bible-preview blockquote')).toContainText(translation === 'webbe' ? 'They will mount up' : 'they will mount up');
    await page.locator('[data-bible-action="add"]').click();
    await expect(page.locator('#bible-status')).toContainText('added to');
    await page.locator('[data-bible-action="add"]').click();
    await expect(page.locator('#bible-status')).toContainText('already in your library');
    await page.locator('#bible-testament').selectOption('NT');
    await expect(page.locator('#bible-book')).toBeDisabled();
    await expect(page.locator('#bible-status')).toContainText('No books match');
    await chooseBibleVerse(page, translation, 'John', '3', '16');
    await expect(page.locator('#bible-preview h3')).toHaveText(`John 3:16 · ${translation === 'webbe' ? 'WEB British' : 'BSB'}`);
    await expect(page.locator('#bible-preview blockquote')).toContainText(translation === 'webbe' ? 'only born Son' : 'one and only Son');
    await page.locator('[data-bible-action="add"]').click();
    await expect(page.locator('#bible-status')).toContainText('added to');
    await page.locator('[data-bible-action="close"]').click();
  }
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
  expect(saved.official).toHaveLength(4);
  expect(saved.personal).toEqual([]);
  expect(bibleRequests.filter(url => url.endsWith('/manifest.json'))).toHaveLength(2);
  expect(bibleRequests.length).toBeLessThan(15);
  await page.reload();
  const card = page.locator('.verse-card').filter({ has: page.getByRole('heading', { name: 'John 3:16 · BSB', exact: true }) });
  await card.locator('[data-start]').click();
  const text = (await page.locator('blockquote').textContent())!;
  await expect(page.locator('.practice-heading')).toContainText('Official Bible selection');
  await page.locator('[data-action="next"]').click();
  await solveBank(page);
  await solveBank(page);
  await page.locator('#answer').fill(text);
  await page.locator('[data-action="check-recall"]').click();
  await expect(page.locator('.results .lead')).toContainText('unaided');
  await preferences(page);
  await page.locator('#transfer-panel summary').click();
  const downloaded = page.waitForEvent('download');
  await page.locator('[data-dialog-action="export"]').click();
  const file = await downloaded;
  const bytes = await readFile((await file.path())!);
  const nextDevice = await browser.newContext({ viewport: { width: 360, height: 800 } });
  try {
    const fresh = await nextDevice.newPage();
    await fresh.goto(page.url());
    await preferences(fresh);
    await fresh.locator('#transfer-panel summary').click();
    await fresh.locator('#import-file').setInputFiles({ name: 'verse-recall-backup.verse-recall.json', mimeType: 'application/json', buffer: bytes });
    await expect(fresh.locator('#import-preview')).toContainText('4 source-validated official Bible selection');
    await fresh.locator('[data-dialog-action="confirm-import"]').click();
    await expect(fresh.locator('#dialog-message')).toContainText('saved on this device');
    await closePreferences(fresh);
    await expect(fresh.locator('.results .lead')).toContainText('unaided');
    const restored = await fresh.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
    expect(restored.official).toHaveLength(4);
    expect(Object.values(restored.progress).map(p => (p as { unaided: number }).unaided)).toEqual([1]);
    await fresh.reload();
    await expect(fresh.locator('.results .lead')).toContainText('unaided');
  } finally { await nextDevice.close(); }
});

test('KJV is the default translation with its rights note and visible version labels', async ({ page }) => {
  const bibleRequests: string[] = [];
  page.on('request', request => { if (request.url().includes('/bibles/')) bibleRequests.push(request.url()); });
  await page.goto('./');
  await expect(page.locator('.verse-card h3').first()).toHaveText('Psalm 119:11 · KJV');
  await expect(page.locator('.hero .primary')).toContainText('Psalm 119:11 · KJV');
  await expect(page.locator('#daily-heading')).toContainText('· KJV');
  await expect(page.locator('footer')).toContainText('Joshua 1:8 · KJV');
  await page.locator('[data-action="browse-bibles"]').click();
  await expect(page.locator('#bible-translation')).toHaveValue('kjv');
  await expect(page.locator('[data-bible-action="add"]')).toBeEnabled();
  expect(bibleRequests.some(url => url.includes('/kjv1-'))).toBe(true);
  await chooseBibleVerse(page, 'kjv', 'Psalm', '23', '1');
  await expect(page.locator('#bible-preview blockquote')).toHaveText('The LORD is my shepherd; I shall not want.');
  await expect(page.locator('#bible-preview')).toContainText('In the United Kingdom, rights are vested in the Crown and administered by Cambridge University Press.');
  await expect(page.locator('#bible-preview a', { hasText: 'Rights' })).toHaveAttribute('href', /cambridge\.org/);
  await page.locator('[data-bible-action="add"]').click();
  await expect(page.locator('#bible-status')).toContainText('added to');
  await page.locator('[data-bible-action="close"]').click();
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
  expect(saved.preferences.translation).toBe('kjv');
  expect(saved.official.map((v: { translation: string; snapshot: string }) => [v.translation, v.snapshot])).toEqual([['kjv', expect.stringMatching(/^kjv1-/)]]);
  await preferences(page);
  await expect(page.locator('#translation option[value="kjv"]')).toHaveText('KJV (King James)');
  await page.locator('#translations-panel summary').click();
  await expect(page.locator('#translations-panel')).toContainText('King James Version (KJV)');
  await expect(page.locator('#translations-panel')).toContainText('not legal advice');
  await expect(page.locator('#translation')).toHaveValue('kjv');
  await closePreferences(page);
  await expect(page.locator('.verse-card')).toHaveCount(4);
});

test('saved Bible choices and exercise versions stay intact when the default changes', async ({ page }) => {
  const seed = freshState();
  seed.preferences.translation = 'webbe';
  seed.run = startRun(passages[0]);
  await page.addInitScript(({ key, state }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(state));
  }, { key: STORAGE_KEY, state: seed });
  await page.goto('./');
  await expect(page.locator('.practice-heading')).toContainText('Psalm 119:11 · WEB British');
  await expect(page.locator('blockquote.verse')).toHaveText(passages[0].text);
  await preferences(page);
  await expect(page.locator('#translation')).toHaveValue('webbe');
  await page.locator('#translation').selectOption('bsb');
  await closePreferences(page);
  await expect(page.locator('.practice-heading')).toContainText('Psalm 119:11 · WEB British');
  await expect(page.locator('blockquote.verse')).toHaveText(passages[0].text);
  await page.locator('nav [data-nav="library"]').click();
  await expect(page.locator('.verse-card h3').first()).toHaveText('Psalm 119:11 · BSB');
  await page.reload();
  await preferences(page);
  await expect(page.locator('#translation')).toHaveValue('bsb');
  await closePreferences(page);
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
  expect(saved.run.key).toBe(seed.run.key);
});

test('search labels and add actions follow displayed wording during a slow version switch', async ({ page }) => {
  const seed = freshState();
  seed.preferences.translation = 'bsb';
  await page.addInitScript(({ key, state }) => localStorage.setItem(key, JSON.stringify(state)), { key: STORAGE_KEY, state: seed });
  await openFind(page);
  await page.locator('#find-query').fill('John 3:16');
  await page.locator('#find-query').press('Enter');
  const result = page.locator('.find-result').first();
  await expect(result.locator('h3')).toHaveText('John 3:16 · BSB');
  await expect(result.locator('blockquote')).toContainText('one and only Son');
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  let requested!: () => void;
  const started = new Promise<void>(resolve => { requested = resolve; });
  await page.route('**/kjv/JOH-3.json', async route => { requested(); await waiting; await route.continue(); });
  await page.locator('[data-find-translation="kjv"]').click();
  await started;
  await expect(result.locator('h3')).toHaveText('John 3:16 · BSB');
  await result.locator('[data-find-add]').click();
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
  expect(saved.official[0].translation).toBe('bsb');
  release();
  await expect(result.locator('h3')).toHaveText('John 3:16 · KJV');
  await expect(result.locator('blockquote')).toContainText('only begotten Son');
});

test('open in links show the same reference on Bible Gateway', async ({ page }) => {
  const external: string[] = [];
  page.on('request', request => { if (request.url().includes('biblegateway')) external.push(request.url()); });
  await page.goto('./');
  await page.locator('.verse-card [data-start]').first().click();
  const reference = (await page.locator('.verse-citation').textContent())!.split(' · ')[0];
  const links = page.locator('.practice-card .open-in a');
  await expect(links).toHaveText(['NKJV ↗', 'AMP ↗', 'MSG ↗', 'NLT ↗', 'ESV ↗']);
  for (const link of await links.all()) {
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(link).toHaveAttribute('aria-label', new RegExp(`^Open ${reference} in the .+ on Bible Gateway \\(opens in a new tab\\)$`));
  }
  await expect(links.first()).toHaveAttribute('href', `https://www.biblegateway.com/passage/?search=${encodeURIComponent(reference)}&version=NKJV`);
  await page.locator('[data-nav="today"]').first().click();
  await preferences(page);
  await expect(page.locator('#openIn')).toHaveValue('NKJV');
  await page.locator('#openIn').selectOption('ESV');
  await closePreferences(page);
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
  expect(saved.preferences.openIn).toBe('ESV');
  await page.reload();
  await expect(links.first()).toHaveText('ESV ↗');
  await expect(links.first()).toHaveAttribute('href', /version=ESV$/);
  await page.locator('[data-nav="today"]').first().click();
  await chooseBibleVerse(page, 'webbe', 'John', '3', '16');
  await expect(page.locator('#bible-preview .open-in a').first()).toHaveAttribute('href', 'https://www.biblegateway.com/passage/?search=John%203%3A16&version=ESV');
  await page.locator('#bible-end').selectOption('17');
  await expect(page.locator('#bible-preview .open-in a').first()).toHaveAttribute('href', 'https://www.biblegateway.com/passage/?search=John%203%3A16-17&version=ESV');
  expect(external).toEqual([]);
});

test('Bible picker shows loading errors and rejects oversized ranges', async ({ page }) => {
  await page.route('**/bibles/**/manifest.json', route => route.abort());
  await page.goto('./');
  await page.locator('[data-action="browse-bibles"]').click();
  await expect(page.locator('#bible-picker [role="alert"]')).toContainText('Check your connection');
  await page.unroute('**/bibles/**/manifest.json');
  await page.locator('[data-bible-action="retry"]').click();
  await expect(page.locator('[data-bible-action="add"]')).toBeEnabled();
  await page.locator('#bible-end').selectOption('31');
  await expect(page.locator('#bible-status')).toContainText('exceeds the exercise limit');
  await expect(page.locator('[data-bible-action="add"]')).toBeDisabled();
  await page.locator('#bible-end').selectOption('2');
  await expect(page.locator('[data-bible-action="add"]')).toBeEnabled();
  await expect(page.locator('#bible-preview h3')).toHaveText('Genesis 1:1–2 · KJV');
  for (const width of [360, 768, 1440]) {
    await page.setViewportSize({ width, height: width === 360 ? 800 : 900 });
    expect(await page.locator('#bible-picker').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: `verification/bible-picker-${width}.png`, fullPage: true });
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-action="browse-bibles"]')).toBeFocused();
  expect(await page.evaluate(key => localStorage.getItem(key), STORAGE_KEY)).toBeNull();
});

test('memory plans load verified verses on demand and track plan progress', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const bibleRequests: string[] = [];
  page.on('request', request => { if (request.url().includes('/bibles/')) bibleRequests.push(request.url()); });
  await page.goto('./');
  await page.locator('nav [data-nav="plans"]').click();
  await expect(page.locator('nav [data-nav="plans"]')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.plan-tile')).toHaveCount(10);
  expect(bibleRequests).toEqual([]);
  await page.locator('[data-plan="foundations"]').click();
  await expect(page.locator('#page-title')).toHaveText('Foundations');
  await expect(page.locator('.plan-verses li')).toHaveCount(10);
  await expect(page.locator('.plan-verses li').first()).toContainText('Not yet practised');
  await page.locator('main .primary').click();
  await expect(page.locator('.practice-heading')).toContainText('John 3:16');
  await expect(page.locator('.practice-heading')).toContainText('Official Bible selection');
  await expect(page.locator('blockquote')).toContainText('only begotten Son');
  const text = (await page.locator('blockquote').textContent())!;
  await page.locator('[data-action="next"]').click();
  await solveBank(page);
  await solveBank(page);
  await page.locator('#answer').fill(text);
  await page.locator('[data-action="check-recall"]').click();
  await expect(page.locator('.results .lead')).toHaveText('An exact, unaided recall.');
  await page.locator('.results [data-nav="today"]').click();
  await expect(page.locator('.feature-card').filter({ hasText: 'YOUR PLAN' })).toContainText('Foundations');
  await expect(page.locator('.feature-card [data-plan="foundations"]')).toContainText('Continue with Romans 3:23');
  await page.locator('nav [data-nav="progress"]').click();
  await expect(page.locator('.plan-progress [data-plan="foundations"]')).toContainText('1 of 10 kept');
  await expect(page.locator('.plan-progress [data-plan="psalm-23"]')).toContainText('0 of 4 kept');
  await page.locator('.plan-progress [data-plan="foundations"]').click();
  await expect(page.locator('.plan-verses li').first()).toContainText('Kept');
  await expect(page.locator('main .primary')).toContainText('Continue with Romans 3:23');
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
  expect(saved.official).toHaveLength(1);
  expect(saved.official[0]).toMatchObject({ translation: 'kjv', book: 'JOH', chapter: 3, start: 16, end: 16 });
  await page.locator('.plan-verses [data-plan-verse="0"]').click();
  await expect(page.locator('.practice-heading')).toContainText('John 3:16');
  expect((await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY)).official).toHaveLength(1);
  await page.locator('.practice-top [data-nav="today"]').click();
  await preferences(page);
  await page.locator('#translation').selectOption('bsb');
  await closePreferences(page);
  await page.locator('nav [data-nav="plans"]').click();
  await page.locator('[data-plan="foundations"]').click();
  await expect(page.locator('.practice-top .pill')).toHaveText('Berean Standard Bible');
  await expect(page.locator('.plan-verses li').first()).toContainText('Not yet practised');
  await page.locator('.practice-top [data-nav="plans"]').click();
  await expect(page.locator('.plan-tile')).toHaveCount(10);
  expect(errors).toEqual([]);
});

test('verse of the day is stable, loads only when opened and reports failures', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-03-01T09:00:00'));
  const bibleRequests: string[] = [];
  page.on('request', request => { if (request.url().includes('/bibles/')) bibleRequests.push(request.url()); });
  await page.route('**/bibles/**/manifest.json', route => route.abort());
  await page.goto('./');
  const reference = (await page.locator('#daily-heading').textContent())!;
  await page.reload();
  await expect(page.locator('#daily-heading')).toHaveText(reference);
  expect(bibleRequests).toEqual([]);
  await page.locator('[data-action="daily"]').click();
  await expect(page.locator('.daily [role="alert"]')).toContainText(`${reference} could not be opened`);
  expect(await page.evaluate(key => localStorage.getItem(key), STORAGE_KEY)).toBeNull();
  await page.unroute('**/bibles/**/manifest.json');
  await page.locator('[data-action="daily"]').click();
  await expect(page.locator('.practice-heading')).toContainText(reference);
  await expect(page.getByRole('alert')).toHaveCount(0);
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
  expect(saved.official).toHaveLength(1);
  expect(saved.run.mode).toBe('learn');
});

test('welcome tour invites new visitors, walks every section and can be replayed', async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('.tour.invite')).toBeVisible();
  await expect(page.locator('main .tour')).toHaveCount(0);
  await page.locator('[data-action="tour"]').first().click();
  const views = ['today', 'plans', 'find', 'library', 'review', 'progress'];
  for (const [index, view] of views.entries()) {
    await expect(page.locator('.tour .eyebrow')).toContainText(`${index + 1} OF ${views.length}`);
    await expect(page.locator('#tour-title')).toBeFocused();
    await expect(page.locator(`nav [data-nav="${view}"]`)).toHaveAttribute('aria-current', 'page');
    if (index < views.length - 1) await page.locator('[data-action="tour-next"]').click();
  }
  await page.locator('[data-action="tour-back"]').click();
  await expect(page.locator('nav [data-nav="review"]')).toHaveAttribute('aria-current', 'page');
  await page.locator('[data-action="tour-next"]').click();
  await page.locator('[data-action="tour-end"]').click();
  await expect(page.locator('.tour')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.tour')).toHaveCount(0);
  expect(await page.evaluate(key => localStorage.getItem(key), STORAGE_KEY)).toBeNull();
  await page.locator('nav [data-nav="progress"]').click();
  await page.locator('main [data-action="tour"]').click();
  await expect(page.locator('#tour-title')).toHaveText('Today');
  await page.locator('[data-action="tour-end"]').click();
  await expect(page.locator('.tour')).toHaveCount(0);

  const returning = freshState();
  returning.progress[passageKey(passages[0])] = finish(passages[0], startRun(passages[0], 'learn'), undefined, Date.now() - 86_400_000 * 30);
  await page.evaluate(() => localStorage.clear());
  await page.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(returning) });
  await page.reload();
  await expect(page.locator('.tour')).toHaveCount(0);
  await expect(page.locator('nav [data-nav="review"] .count')).toContainText('1');
  await page.locator('nav [data-nav="review"]').click();
  await expect(page.locator('main [data-review]')).toHaveCount(1);
});

test('every section fits phones, tablets and desktops', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('./');
  for (const width of [360, 768, 1440]) {
    await page.setViewportSize({ width, height: width === 360 ? 800 : 1000 });
    for (const view of ['today', 'plans', 'find', 'library', 'review', 'progress']) {
      await page.locator(`nav [data-nav="${view}"]`).click();
      await expect(page.locator(`nav [data-nav="${view}"]`)).toHaveAttribute('aria-current', 'page');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await expect.poll(() => page.locator('button:visible, select:visible, summary:visible').evaluateAll(nodes =>
        nodes.filter(node => node.getBoundingClientRect().height < 44).map(node => node.textContent))).toEqual([]);
      const nav = await page.locator('nav').boundingBox();
      const settings = await page.locator('#open-preferences').boundingBox();
      if (width < 900) expect(nav!.y).toBeGreaterThan(settings!.y + settings!.height - 1);
      if (view === 'today' || view === 'plans' || view === 'progress') await page.screenshot({ path: `verification/${view}-${width}.png`, fullPage: true });
    }
    await page.locator('[data-plan]').first().click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `verification/plan-detail-${width}.png`, fullPage: true });
  }
  expect(errors).toEqual([]);
});

test('collection actions leave comfortable footer clearance without obscuring keyboard focus', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('./');
  for (const width of [360, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const view of ['today', 'library']) {
      await page.locator(`nav [data-nav="${view}"]`).click();
      await page.keyboard.press('Tab');
      const choose = page.locator('[data-action="browse-bibles"]');
      await choose.focus();
      await expect(choose).toBeFocused();
      const clearance = await choose.evaluate(button => {
        const bounds = button.getBoundingClientRect();
        const outline = getComputedStyle(button);
        const actions = button.closest('.actions')!.getBoundingClientRect();
        const footer = document.querySelector('footer')!.getBoundingClientRect();
        return {
          gap: footer.top - actions.bottom,
          focusClearance: footer.top - bounds.bottom - parseFloat(outline.outlineOffset) - parseFloat(outline.outlineWidth),
          outline: outline.outlineStyle,
        };
      });
      expect(clearance.gap).toBeGreaterThanOrEqual(32);
      expect(clearance.outline).toBe('solid');
      expect(clearance.focusClearance).toBeGreaterThanOrEqual(24);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (view === 'library' && width !== 768) {
        const crop = await page.evaluate(() => {
          const note = document.querySelector('.collection-note')!.getBoundingClientRect();
          const footer = document.querySelector('footer')!.getBoundingClientRect();
          const top = Math.max(0, note.top + scrollY - 16);
          return { x: 0, y: top, width: innerWidth, height: Math.min(document.documentElement.scrollHeight - top, footer.top + scrollY + 120 - top) };
        });
        await page.screenshot({ path: `verification/library-footer-after-${width}.png`, fullPage: true, clip: crop });
      }
    }
  }
});

test('streaks, freezes, XP and badges celebrate practice gently', async ({ page }) => {
  const seed = freshState();
  seed.run = startRun(passages[0], 'review');
  seed.journey = { xp: 100, current: 6, best: 6, lastDay: localDay(Date.now()) - 2, freezes: 1 };
  await page.addInitScript(({ key, value }) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, { key: STORAGE_KEY, value: JSON.stringify(seed) });
  await page.goto('./');
  await page.locator('#answer').fill(passages[0].text);
  await page.locator('[data-action="check-recall"]').click();
  const reward = page.locator('.reward');
  await expect(reward.locator('h2')).toHaveText('+25 XP');
  await expect(reward).toContainText('Day 7 of your rhythm.');
  await expect(reward).toContainText('A streak freeze kept your rhythm through 1 quiet day.');
  await expect(reward).toContainText('You earned a streak freeze');
  await expect(reward.locator('.badge-earned strong')).toHaveText(['New badge: First step', 'New badge: Kept close', 'New badge: A week of days']);
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
  expect(saved.journey).toEqual({ xp: 125, current: 7, best: 7, lastDay: localDay(Date.now()), freezes: 1 });
  await page.locator('.results [data-nav="today"]').click();
  await expect(page.locator('.rhythm .stat-row div').first()).toHaveText(/7\s*days in a row/u);
  await expect(page.locator('.xp-line')).toHaveText('125 XP · 1 streak freeze saved');
  await page.locator('[data-nav="progress"]').click();
  await expect(page.locator('[aria-label="Rhythm summary"]')).toContainText('125');
  await expect(page.locator('.badge.earned')).toHaveCount(4);
  await expect(page.locator('.badge:not(.earned)').first()).toContainText('Not yet');
  await page.reload();
  await page.locator('[data-nav="progress"]').click();
  await expect(page.locator('.badge.earned')).toHaveCount(4);
});

test('first-letter hints and optional read-aloud', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown> & { spoken: unknown[]; cancelled: number; current: { onend?: (() => void) | null } | null };
    w.spoken = [];
    w.cancelled = 0;
    w.current = null;
    class Utterance { lang = ''; rate = 1; voice: unknown = null; onend: (() => void) | null = null; onerror: (() => void) | null = null; constructor(public text: string) {} }
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: Utterance, configurable: true });
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
      speak: (u: Utterance) => { w.spoken.push({ text: u.text, lang: u.lang, rate: u.rate, voice: (u.voice as { name?: string } | null)?.name }); w.current = u; },
      cancel: () => { w.cancelled++; },
      getVoices: () => [{ lang: 'en-US', name: 'US' }, { lang: 'en-GB', name: 'British' }],
    } });
  });
  const seed = freshState();
  seed.run = startRun(passages[0]);
  await page.addInitScript(({ key, value }) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, { key: STORAGE_KEY, value: JSON.stringify(seed) });
  await page.goto('./');
  const listen = page.locator('[data-action="listen"]');
  await expect(listen).toHaveText(/Listen/u);
  await listen.click();
  await expect(listen).toHaveAttribute('aria-pressed', 'true');
  await expect(listen).toHaveText(/Stop reading/u);
  await expect(listen).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as { spoken: unknown[] }).spoken)).toEqual([{ text: `${passages[0].reference}. ${passages[0].text}`, lang: 'en-GB', rate: 0.9, voice: 'British' }]);
  await page.evaluate(() => (window as unknown as { current: { onend: () => void } }).current.onend());
  await expect(listen).toHaveText(/Listen/u);
  await expect(listen).toHaveAttribute('aria-pressed', 'false');
  await listen.click();
  const before = await page.evaluate(() => (window as unknown as { cancelled: number }).cancelled);
  await page.locator('[data-action="next"]').click();
  expect(await page.evaluate(() => (window as unknown as { cancelled: number }).cancelled)).toBeGreaterThan(before);
  await solveBank(page);
  await solveBank(page);
  await expect(page.locator('.letters')).toHaveCount(0);
  await page.locator('[data-action="letters"]').click();
  await expect(page.locator('.letters')).toHaveText(firstLetters(passages[0].text));
  await expect(page.locator('#feedback')).toHaveText('First letters shown. This session will not count as unaided recall.');
  await expect(page.locator('[data-action="letters"]')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.letters')).toHaveText(firstLetters(passages[0].text));
  await page.locator('#answer').fill(passages[0].text);
  await page.locator('[data-action="check-recall"]').click();
  await expect(page.locator('.results .lead')).toHaveText('Exact recall with help — not unaided mastery.');
  await expect(page.locator('.result-stats')).toContainText('1hints used');
  await expect(page.locator('.results [data-action="listen"]')).toBeVisible();
});

test('read-aloud stays hidden when the browser cannot speak', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'speechSynthesis', { value: undefined, configurable: true }));
  const seed = freshState();
  seed.run = startRun(passages[0]);
  await page.addInitScript(({ key, value }) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, { key: STORAGE_KEY, value: JSON.stringify(seed) });
  await page.goto('./');
  await expect(page.locator('blockquote')).toHaveText(passages[0].text);
  await expect(page.locator('[data-action="listen"]')).toHaveCount(0);
});const axePath = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
async function axeViolations(page: Page) {
  await page.addScriptTag({ path: axePath });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (context: Document, options: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } }).axe;
    const result = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
    return result.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`);
  });
}

test('find a verse by phrase, typo or spoken reference and act on the results', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('./');
  await page.locator('nav [data-nav="find"]').click();
  await expect(page.locator('#page-title')).toHaveText('What do you remember?');
  await page.locator('#find-query').fill('lamp for my feet');
  await page.locator('#find-query').press('Enter');
  const first = page.locator('.find-result').first();
  await expect(first.locator('h3')).toHaveText('Psalm 119:105 · KJV');
  await expect(page.locator('#find-status')).toContainText('Best match: Psalm 119:105');
  await expect(first.locator('mark')).toContainText(['lamp', 'feet']);
  await expect(first.locator('.find-score')).toContainText('Keywords');
  await expect(first.locator('.open-in a').first()).toHaveAttribute('href', /search=Psalm%20119%3A105&version=NKJV$/);
  await first.locator('.find-context summary').click();
  await expect(first.locator('.find-context p')).toHaveCount(5);

  await page.locator('[data-find-translation="kjv"]').click();
  await expect(page.locator('[data-find-translation="kjv"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-find-translation="kjv"]')).toBeFocused();
  await expect(first.locator('blockquote')).toContainText('Thy word is a lamp unto my feet');
  await first.locator('[data-find-add]').click();
  await expect(page.locator('#find-status')).toContainText('added');
  await first.locator('[data-find-add]').click();
  await expect(page.locator('#find-status')).toContainText('already in your library');
  let saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
  expect(saved.official.map((v: { translation: string; book: string }) => v.translation)).toEqual(['kjv']);
  expect(saved.searches).toEqual(['lamp for my feet']);

  await page.locator('#find-query').fill('lamp unto my feat');
  await page.locator('#find-query').press('Enter');
  await expect(first.locator('h3')).toHaveText('Psalm 119:105 · KJV');
  await page.locator('[data-find-query="John three sixteen"]').first().click();
  await expect(first.locator('h3')).toHaveText('John 3:16 · KJV');
  await expect(first.locator('.find-score')).toContainText('Reference');
  await expect(page.locator('#find-query')).toHaveValue('John three sixteen');

  await first.locator('[data-find-open]').click();
  await expect(page.locator('#bible-translation')).toHaveValue('kjv');
  await expect(page.locator('#bible-preview blockquote')).toContainText('For God so loved the world');
  await page.locator('[data-bible-action="close"]').click();
  await expect(first.locator('[data-find-open]')).toBeFocused();

  await page.reload();
  await page.locator('nav [data-nav="find"]').click();
  const history = page.locator('.find-history .chip');
  await expect(history).toHaveText(['John three sixteen', 'lamp unto my feat', 'lamp for my feet']);
  await page.locator('[data-action="find-clear-history"]').click();
  await expect(page.locator('.find-history')).toHaveCount(0);
  saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
  expect(saved.searches).toBeUndefined();

  await page.locator('#find-query').fill('qwxz zzvv');
  await page.locator('#find-query').press('Enter');
  await expect(page.locator('.empty-state')).toContainText('No verses matched');
  await page.locator('#find-query').fill('Romans 8:28');
  await page.locator('#find-query').press('Enter');
  await page.locator('.find-result').first().locator('[data-find-practise]').click();
  await expect(page.locator('.practice-heading')).toContainText('Romans 8:28');
  expect(errors).toEqual([]);
});

// A stand-in for the browser speech service. Tests drive it through window.__recognition.
const FAKE_SPEECH = () => {
  class FakeRecognition {
    lang = ''; interimResults = false; continuous = false; maxAlternatives = 1;
    onresult: ((event: unknown) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    onend: (() => void) | null = null;
    onstart: (() => void) | null = null;
    heard: string[] = [];
    start() { (window as unknown as { __recognition: FakeRecognition }).__recognition = this; this.onstart?.(); }
    say(text: string, isFinal = false) { this.heard = [text]; this.onresult?.({ results: [{ isFinal, 0: { transcript: text } }] }); }
    results: { isFinal: boolean; 0: { transcript: string } }[] = [];
    /** Continuous listening: replaces the pending interim result, or adds a new one. */
    live(text: string, isFinal = false) {
      const item = { isFinal, 0: { transcript: text } };
      const last = this.results.length - 1;
      if (last >= 0 && !this.results[last].isFinal) this.results[last] = item; else this.results.push(item);
      this.onresult?.({ resultIndex: this.results.length - 1, results: this.results });
    }
    stop() { this.onend?.(); }
    abort() { this.onerror?.({ error: 'aborted' }); this.onend?.(); }
    fail(error: string) { this.onerror?.({ error }); this.onend?.(); }
  }
  (window as unknown as { webkitSpeechRecognition: unknown }).webkitSpeechRecognition = FakeRecognition;
  delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
};
// A stand-in for the Whisper worker: the real engine downloads about 58 MB, which the CI suite must not do.
const FAKE_WHISPER = `let downloaded = false;
self.onmessage = event => {
  const request = event.data;
  if (request.type === 'check') postMessage({ type: 'status', downloaded });
  if (request.type === 'download') {
    postMessage({ type: 'progress', loaded: 29, total: 58 });
    setTimeout(() => { downloaded = true; postMessage({ type: 'downloaded' }); }, 400);
  }
  if (request.type === 'transcribe') {
    if (!(request.audio instanceof Float32Array) || !request.audio.length) return postMessage({ type: 'error', message: 'No audio reached the engine.' });
    postMessage({ type: 'preparing' });
    setTimeout(() => postMessage({ type: 'text', text: 'a lamp unto my feet' }), 200);
  }
};`;
async function openFind(page: Page) {
  await page.goto('./');
  await page.locator('nav [data-nav="find"]').click();
  await expect(page.locator('#page-title')).toHaveText('What do you remember?');
}
async function openSearchOptions(page: Page) {
  const options = page.locator('.find-options');
  if (await options.getAttribute('open') === null) await options.locator('summary').click();
}
const recognition = (page: Page, script: string) => page.evaluate(script);

test('Find prioritizes search results while optional settings never conceal active consent', async ({ page }) => {
  await page.route('**/meaning.worker*', route => route.fulfill({ contentType: 'text/javascript', body: FAKE_MEANING }));
  await openFind(page);
  const options = page.locator('.find-options');
  await expect(options).not.toHaveAttribute('open', '');
  await expect(page.locator('[data-action="meaning-offer"]')).not.toBeVisible();
  await expect(page.locator('.voice-note')).toBeVisible();
  await expect(page.locator('.find-search [aria-label="Show results in"]')).toBeVisible();
  await page.locator('[data-find-translation="kjv"]').focus();
  await page.keyboard.press('Tab');
  await expect(options.locator('summary')).toBeFocused();
  await page.locator('#find-query').fill('lamp for my feet');
  await page.locator('#find-query').press('Enter');
  const first = page.locator('.find-search .find-result').first();
  await expect(first.locator('h3')).toHaveText('Psalm 119:105 · KJV');
  await expect(first.locator('.find-kind')).toHaveText('Wording match');
  expect(await options.evaluate(node => Boolean(node.compareDocumentPosition(document.querySelector('.find-results')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await expect(page.locator('#find-status')).toContainText('Best match: Psalm 119:105 · KJV.');
  await first.screenshot({ path: 'verification/find-result-card.png' });
  expect(await first.evaluate(node => Boolean(node.querySelector('blockquote')!.compareDocumentPosition(node.querySelector('.find-score')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  expect(await page.locator('.find-results').evaluate(node => Boolean(node.compareDocumentPosition(document.querySelector('.find-live-section')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  for (const width of [360, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const speak = await page.locator('[data-action="find-voice"]').boundingBox();
    const search = await page.locator('.find-form [type="submit"]').boundingBox();
    expect(speak!.y).toBe(search!.y);
    expect(speak!.x + speak!.width).toBeLessThan(search!.x);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await openSearchOptions(page);
  await page.locator('#find-query').fill('Romans 8:28');
  await page.locator('#find-query').press('Enter');
  await expect(first.locator('.find-kind')).toHaveText('Reference match');
  await expect(options).toHaveAttribute('open', '');
  await page.locator('[data-action="meaning-offer"]').click();
  await expect(page.locator('#meaning-consent-title')).toBeVisible();
  await expect(options.locator('#meaning-consent-title')).toHaveCount(0);
  await options.locator('summary').click();
  await expect(page.locator('[data-action="meaning-download"]')).toBeVisible();
  await page.locator('[data-action="meaning-cancel"]').click();
  await expect(page.locator('#find-status')).toContainText('Meaning search was not downloaded');
  await expect(page.locator('#find-status')).toBeVisible();
  await expect(options).not.toHaveAttribute('open', '');
});

interface WaveformProbe {
  streams: MediaStream[];
  contexts: AudioContext[];
  requests: number;
  level(value: number): void;
  allow?(): void;
}
// Feed genuine Web Audio samples through a microphone-shaped stream, with controllable silence/tone.
const WAVEFORM_INPUT = () => {
  const NativeContext = window.AudioContext;
  const gains: GainNode[] = [];
  const probe: WaveformProbe = { streams: [], contexts: [], requests: 0, level: value => { gains.at(-1)!.gain.value = value; } };
  (window as unknown as { waveformProbe: WaveformProbe }).waveformProbe = probe;
  window.AudioContext = class extends NativeContext {
    constructor(options?: AudioContextOptions) { super(options); probe.contexts.push(this); }
  };
  navigator.mediaDevices.getUserMedia = async () => {
    probe.requests++;
    const generator = new NativeContext();
    const oscillator = generator.createOscillator();
    const gain = generator.createGain();
    gain.gain.value = 0;
    gains.push(gain);
    const destination = generator.createMediaStreamDestination();
    oscillator.connect(gain).connect(destination);
    oscillator.start();
    await generator.resume();
    probe.streams.push(destination.stream);
    return destination.stream;
  };
};
const waveformResources = (page: Page) => page.evaluate(() => {
  const probe = (window as unknown as { waveformProbe: WaveformProbe }).waveformProbe;
  return {
    requests: probe.requests,
    tracksEnded: probe.streams.every(stream => stream.getTracks().every(track => track.readyState === 'ended')),
    contextsClosed: probe.contexts.every(context => context.state === 'closed'),
    contexts: probe.contexts.length,
  };
});

test('phrase waveform follows real samples, shows silence and releases audio on Stop', async ({ page }) => {
  await page.addInitScript(FAKE_SPEECH);
  await page.addInitScript(WAVEFORM_INPUT);
  await openFind(page);
  expect((await waveformResources(page)).requests).toBe(0);
  await page.locator('[data-action="find-voice"]').click();
  const meter = page.getByLabel('Microphone input level');
  await expect(meter).toBeVisible();
  await expect(page.locator('[data-waveform-status]')).toHaveText('Microphone input · quiet');
  expect(await meter.evaluate(node => (node as HTMLMeterElement).value)).toBe(0);
  const silentPath = await page.locator('.voice-waveform path').getAttribute('d');
  await page.evaluate(() => (window as unknown as { waveformProbe: WaveformProbe }).waveformProbe.level(0.6));
  await expect.poll(() => meter.evaluate(node => (node as HTMLMeterElement).value)).toBeGreaterThan(0.1);
  await expect(page.locator('.voice-waveform path')).not.toHaveAttribute('d', silentPath!);
  await expect(page.locator('[data-waveform-status]')).toHaveText('Microphone input · sound detected');
  expect(await axeViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'verification/phrase-waveform.png', fullPage: true });
  await page.locator('[data-action="find-voice"]').click();
  await expect(page.locator('.voice-waveform')).toHaveCount(0);
  await expect.poll(() => waveformResources(page)).toEqual({ requests: 1, contexts: 1, tracksEnded: true, contextsClosed: true });
});

test('live waveform survives rerenders and speech restarts, respects reduced motion and stops on engine change', async ({ page }) => {
  await page.addInitScript(FAKE_SPEECH);
  await page.addInitScript(WAVEFORM_INPUT);
  await page.route('**/whisper.worker*', route => route.fulfill({ contentType: 'text/javascript', body: FAKE_WHISPER }));
  await openFind(page);
  await page.locator('[data-action="live-start"]').click();
  expect((await waveformResources(page)).requests).toBe(0);
  await page.locator('[data-action="live-agree"]').click();
  await expect(page.getByLabel('Microphone input level')).toBeVisible();
  await page.evaluate(() => (window as unknown as { waveformProbe: WaveformProbe }).waveformProbe.level(0.6));
  await expect.poll(() => page.getByLabel('Microphone input level').evaluate(node => (node as HTMLMeterElement).value)).toBeGreaterThan(0.1);
  await recognition(page, 'window.__recognition.onend()');
  await page.locator('[data-action="live-related"]').click();
  await expect(page.locator('[data-waveform-status]')).toHaveText('Microphone input · sound detected');
  expect((await waveformResources(page)).requests).toBe(1);
  await page.screenshot({ path: 'verification/live-waveform.png', fullPage: true });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('.voice-waveform svg')).not.toBeVisible();
  await expect(page.getByLabel('Microphone input level')).toBeVisible();
  await page.evaluate(() => (window as unknown as { waveformProbe: WaveformProbe }).waveformProbe.level(0));
  await expect(page.locator('[data-waveform-status]')).toHaveText('Microphone input · quiet');
  await preferences(page);
  await page.locator('#voice').selectOption('tiny');
  await closePreferences(page);
  await expect.poll(() => waveformResources(page)).toEqual({ requests: 1, contexts: 1, tracksEnded: true, contextsClosed: true });
  await expect(page.locator('.voice-waveform')).toHaveCount(0);
});

test('unavailable waveform sampling does not break spoken search', async ({ page }) => {
  await page.addInitScript(FAKE_SPEECH);
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
  });
  await openFind(page);
  await page.locator('[data-action="find-voice"]').click();
  await expect(page.locator('[data-waveform-status]')).toHaveText('Microphone waveform unavailable. Listening continues.');
  await expect(page.locator('.voice-waveform svg')).not.toBeVisible();
  await recognition(page, "window.__recognition.say('John three sixteen', true); window.__recognition.stop()");
  await expect(page.locator('.find-result').first().locator('h3')).toHaveText('John 3:16 · KJV');
});

test('unavailable Web Audio shows a note without blocking recognition or leaking its stream', async ({ page }) => {
  await page.addInitScript(FAKE_SPEECH);
  await page.addInitScript(WAVEFORM_INPUT);
  await openFind(page);
  await page.evaluate(() => Object.defineProperty(window, 'AudioContext', { value: undefined, configurable: true }));
  await page.locator('[data-action="find-voice"]').click();
  await expect(page.locator('[data-waveform-status]')).toHaveText('Microphone waveform unavailable. Listening continues.');
  await recognition(page, "window.__recognition.say('John three sixteen', true); window.__recognition.stop()");
  await expect(page.locator('.find-result').first().locator('h3')).toHaveText('John 3:16 · KJV');
  await expect.poll(() => waveformResources(page)).toEqual({ requests: 1, contexts: 0, tracksEnded: true, contextsClosed: true });
});

test('stopping the live waveform releases audio immediately but keeps the browser’s final words', async ({ page }) => {
  await page.addInitScript(FAKE_SPEECH);
  await page.addInitScript(WAVEFORM_INPUT);
  await openFind(page);
  await page.locator('[data-action="live-start"]').click();
  await page.locator('[data-action="live-agree"]').click();
  await expect(page.getByLabel('Microphone input level')).toBeVisible();
  await recognition(page, `window.__recognition.stop = function () {
    setTimeout(() => { this.live('Romans eight twenty-eight', true); this.onend(); }, 300);
  }`);
  await page.locator('[data-action="live-stop"]').click();
  await expect.poll(() => waveformResources(page)).toEqual({ requests: 1, contexts: 1, tracksEnded: true, contextsClosed: true });
  await expect(page.locator('.voice-waveform')).toHaveCount(0);
  await expect(page.locator('#find-status')).toHaveText('Live listening stopped. 1 verse heard.');
  await expect(page.locator('#live-list')).toContainText('Romans 8:28');
});

test('browser waveform releases late microphone permission after navigation and audio on speech errors', async ({ page }) => {
  await page.addInitScript(FAKE_SPEECH);
  await page.addInitScript(WAVEFORM_INPUT);
  await openFind(page);
  await page.evaluate(() => {
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const probe = (window as unknown as { waveformProbe: WaveformProbe }).waveformProbe;
    navigator.mediaDevices.getUserMedia = constraints => new Promise(resolve => {
      probe.allow = () => { void get(constraints).then(resolve); };
    });
  });
  await page.locator('[data-action="find-voice"]').click();
  await page.waitForFunction(() => !!(window as unknown as { waveformProbe: WaveformProbe }).waveformProbe.allow);
  await page.locator('nav [data-nav="today"]').click();
  await page.evaluate(() => (window as unknown as { waveformProbe: WaveformProbe }).waveformProbe.allow!());
  await expect.poll(() => waveformResources(page)).toEqual({ requests: 1, contexts: 0, tracksEnded: true, contextsClosed: true });
  await page.reload();
  await page.locator('nav [data-nav="find"]').click();
  await page.locator('[data-action="find-voice"]').click();
  await expect(page.getByLabel('Microphone input level')).toBeVisible();
  await recognition(page, "window.__recognition.fail('network')");
  await expect(page.locator('#find-status')).toContainText('could not be reached');
  await expect.poll(() => waveformResources(page)).toEqual({ requests: 1, contexts: 1, tracksEnded: true, contextsClosed: true });
});

test('find a verse by voice with the browser speech service', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(FAKE_SPEECH);
  await openFind(page);
  const mic = page.locator('[data-action="find-voice"]');
  await expect(mic).toHaveAccessibleName('Speak your search');
  await expect(page.locator('.voice-note')).toContainText('In Chrome, audio goes to Google');
  await page.locator('#find-query').fill('shepherd');
  await mic.click();
  await expect(page.locator('#find-status')).toHaveText('Listening. Speak now, then pause or tap Stop.');
  await expect(mic).toHaveAccessibleName('Stop listening');
  await expect(page.locator('.voice-live')).toContainText('audio is never saved');
  expect(await axeViolations(page)).toEqual([]);
  await recognition(page, "window.__recognition.say('John three')");
  await expect(page.locator('#find-query')).toHaveValue('John three');
  await expect(page.locator('.find-result')).toHaveCount(0);
  await recognition(page, "window.__recognition.say('John three sixteen', true)");
  await mic.click();
  await expect(page.locator('#find-status')).toContainText('Best match: John 3:16 · KJV.');
  await expect(page.locator('#find-query')).toBeFocused();
  await expect(page.locator('.voice-live')).toHaveCount(0);
  await expect(page.locator('.find-result').first().locator('h3')).toHaveText('John 3:16 · KJV');
  await page.locator('#find-query').fill('Romans 8:28');
  await page.locator('#find-query').press('Enter');
  await expect(page.locator('.find-result').first().locator('h3')).toHaveText('Romans 8:28 · KJV');

  await page.locator('#find-query').fill('kept');
  await mic.click();
  await recognition(page, "window.__recognition.fail('not-allowed')");
  await expect(page.locator('#find-status')).toHaveClass(/error/);
  await expect(page.locator('#find-status')).toContainText('Microphone access is blocked');
  await expect(page.locator('#find-query')).toHaveValue('kept');
  await expect(mic).toBeFocused();

  await mic.click();
  await recognition(page, 'window.__recognition.stop()');
  await expect(page.locator('#find-status')).toContainText('Nothing was heard');

  await mic.click();
  await page.locator('nav [data-nav="today"]').click();
  await page.locator('nav [data-nav="find"]').click();
  await expect(mic).toHaveAccessibleName('Speak your search');
  expect(errors).toEqual([]);
});

test('find a verse explains when the browser has no speech service', async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
    delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
  });
  await openFind(page);
  await expect(page.locator('.voice-note')).toContainText('This browser has no speech service.');
  await page.locator('[data-action="find-voice"]').click();
  await expect(page.locator('#find-status')).toContainText('Choose private voice in Settings, or type instead.');
  await page.locator('.voice-note [data-action="preferences"]').click();
  await expect(page.locator('#voice')).toBeVisible();
});

test('unfinished and cancelled speech never starts a search or overwrites edits', async ({ page }) => {
  await page.addInitScript(FAKE_SPEECH);
  await openFind(page);
  const mic = page.locator('[data-action="find-voice"]');
  await mic.click();
  await expect(mic).toHaveAccessibleName('Stop listening');
  await recognition(page, "window.__recognition.say('John three')");
  await recognition(page, 'window.__recognition.stop()');
  await expect(page.locator('#find-status')).toContainText('Nothing was heard');
  await expect(page.locator('.find-result')).toHaveCount(0);
  await expect(page.locator('.find-history')).toHaveCount(0);

  await mic.click();
  await expect(mic).toHaveAccessibleName('Stop listening');
  await recognition(page, "window.__recognition.say('John three')");
  await page.locator('#find-query').fill('Romans 8:28');
  await recognition(page, "window.__recognition.say('John three sixteen', true); window.__recognition.stop()");
  await expect(page.locator('#find-query')).toHaveValue('Romans 8:28');
  await expect(mic).toHaveAccessibleName('Speak your search');
  await expect(page.locator('.find-result')).toHaveCount(0);

  await mic.click();
  await expect(mic).toHaveAccessibleName('Stop listening');
  await page.locator('nav [data-nav="today"]').click();
  await recognition(page, "window.__recognition.say('John three sixteen', true); window.__recognition.stop()");
  await page.locator('nav [data-nav="find"]').click();
  await expect(page.locator('.find-history')).toHaveCount(0);
  await expect(page.locator('#find-query')).toHaveValue('Romans 8:28');
});

test('a newer search wins over a slow spoken search and stale searches are not saved', async ({ page }) => {
  await page.addInitScript(FAKE_SPEECH);
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  let requested!: () => void;
  const started = new Promise<void>(resolve => { requested = resolve; });
  await page.route('**/kjv/JOH-3.json', async route => { requested(); await waiting; await route.continue(); });
  await openFind(page);
  await page.locator('[data-action="find-voice"]').click();
  await expect(page.locator('[data-action="find-voice"]')).toHaveAccessibleName('Stop listening');
  await recognition(page, "window.__recognition.say('John three sixteen', true); window.__recognition.stop()");
  await started;
  await page.locator('#find-query').fill('Romans 8:28');
  await page.locator('#find-query').press('Enter');
  await expect(page.locator('#find-status')).toContainText('Best match: Romans 8:28 · KJV.');
  release();
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.find-result').first().locator('h3')).toHaveText('Romans 8:28 · KJV');
  await expect(page.locator('#find-query')).toHaveValue('Romans 8:28');
  await expect(page.locator('.find-history')).not.toContainText('John three sixteen');
});

test.describe('private voice', () => {
  test.use({ permissions: ['microphone'] });

  test('downloads only after consent, transcribes on this device and works offline', async ({ page, context }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const network: string[] = [];
    page.on('request', request => { if (!request.url().startsWith('http://127.0.0.1')) network.push(request.url()); });
    await page.route('**/whisper.worker*', route => route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_WHISPER }));
    await page.addInitScript(WAVEFORM_INPUT);
    await openFind(page);
    await preferences(page);
    await expect(page.locator('#voice option')).toHaveText(['Browser speech service', 'Private on this device · Standard (58 MB)', 'Private on this device · More accurate (94 MB)']);
    await page.locator('#voice').selectOption('tiny');
    await closePreferences(page);
    let saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
    expect(saved.preferences.voice).toBe('tiny');
    await expect(page.locator('.voice-note')).toContainText('Needs a one-time download of about 58 MB.');

    const mic = page.locator('[data-action="find-voice"]');
    await mic.click();
    await expect(page.locator('#voice-consent-title')).toHaveText('Download private voice?');
    await expect(page.locator('.voice-panel')).toContainText('Your audio is never uploaded.');
    await expect(page.locator('[data-action="voice-download"]')).toBeFocused();
    await page.locator('[data-action="voice-cancel"]').click();
    await expect(page.locator('#find-status')).toContainText('Private voice was not downloaded');
    await expect(page.locator('.voice-panel')).toHaveCount(0);

    await mic.click();
    await page.locator('[data-action="voice-download"]').click();
    await expect(page.locator('#voice-progress')).toHaveAttribute('value', '50');
    await expect(page.locator('#voice-progress-text')).toHaveText('50%');
    await expect(page.locator('#find-status')).toContainText('Private voice is ready');
    await expect(mic).toBeFocused();
    await expect(page.locator('.voice-note')).toContainText('Downloaded and available offline.');

    // Warm verified search content; the dev server has no offline service worker.
    await page.locator('#find-query').fill('a lamp unto my feet');
    await page.locator('#find-query').press('Enter');
    await expect(page.locator('#find-status')).toContainText('Best match: Psalm 119:105 · KJV.');
    await context.setOffline(true);
    await mic.click();
    await expect(page.locator('#find-status')).toContainText('Recording on this device');
    await expect(page.locator('.voice-live')).toContainText('Recording on this device · audio is never saved');
    await expect(page.getByLabel('Microphone input level')).toBeVisible();
    expect((await waveformResources(page)).requests).toBe(1);
    await page.waitForTimeout(600);
    await mic.click();
    await expect(page.locator('#find-status')).toContainText('Best match: Psalm 119:105 · KJV.');
    await expect(page.locator('#find-query')).toHaveValue('a lamp unto my feet');
    await expect.poll(() => waveformResources(page)).toEqual({ requests: 1, contexts: 2, tracksEnded: true, contextsClosed: true });
    expect(network).toEqual([]);
    await context.setOffline(false);
    await expect(page.locator('.find-result').first().locator('h3')).toHaveText('Psalm 119:105 · KJV');

    await page.locator('[data-action="voice-remove"]').click();
    await expect(page.locator('#find-status')).toHaveText('Private voice was removed from this device.');
    saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), STORAGE_KEY);
    expect(saved.preferences.voice).toBe('tiny');
    expect(errors).toEqual([]);
  });

  test('handles a blocked microphone and passes an accessibility sweep', async ({ page }) => {
    await page.route('**/whisper.worker*', route => route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_WHISPER }));
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
    });
    await page.setViewportSize({ width: 360, height: 800 });
    await openFind(page);
    await preferences(page);
    await page.locator('#voice').selectOption('base');
    await closePreferences(page);
    await page.locator('[data-action="find-voice"]').click();
    await expect(page.locator('[data-action="voice-download"]')).toHaveText('Download 94 MB');
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(300); // let colour transitions finish before measuring contrast
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await axeViolations(page), colorScheme).toEqual([]);
    }
    await page.screenshot({ path: 'verification/find-voice-consent-360.png', fullPage: true });
    await page.locator('[data-action="voice-download"]').click();
    await expect(page.locator('#find-status')).toContainText('Private voice is ready');
    await page.locator('[data-action="find-voice"]').click();
    await expect(page.locator('#find-status')).toContainText('Microphone access is blocked');
    await expect(page.locator('#find-status')).toHaveClass(/error/);
    await expect(page.locator('[data-action="find-voice"]')).toBeFocused();
  });

  test('leaving Find cancels voice even when microphone permission is still pending', async ({ page }) => {
    await page.route('**/whisper.worker*', route => route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_WHISPER }));
    await page.addInitScript(() => {
      const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      const w = window as unknown as { allowMicrophone?: () => void; microphoneStream?: MediaStream };
      navigator.mediaDevices.getUserMedia = constraints => new Promise(resolve => {
        w.allowMicrophone = () => { void get(constraints).then(stream => { w.microphoneStream = stream; resolve(stream); }); };
      });
    });
    await openFind(page);
    await preferences(page);
    await page.locator('#voice').selectOption('tiny');
    await closePreferences(page);
    await page.locator('[data-action="find-voice"]').click();
    await page.locator('[data-action="voice-download"]').click();
    await expect(page.locator('#find-status')).toContainText('Private voice is ready');
    await page.locator('[data-action="find-voice"]').click();
    await page.waitForFunction(() => Boolean((window as unknown as { allowMicrophone?: () => void }).allowMicrophone));
    await page.locator('nav [data-nav="today"]').click();
    await page.evaluate(() => (window as unknown as { allowMicrophone: () => void }).allowMicrophone());
    await expect.poll(() => page.evaluate(() =>
      (window as unknown as { microphoneStream?: MediaStream }).microphoneStream?.getTracks().every(track => track.readyState === 'ended')
    )).toBe(true);
    await page.locator('nav [data-nav="find"]').click();
    await expect(page.locator('[data-action="find-voice"]')).toHaveAccessibleName('Speak your search');
    await expect(page.locator('.find-history')).toHaveCount(0);
    await expect(page.locator('.voice-live')).toHaveCount(0);
  });
});

// A stand-in for the meaning worker: the real model and vectors download about 58 MB, which the CI suite must not do.
const PSALM_119_105 = loadIndex().table.ordinal('PSA', 119, 105)!;
const FAKE_MEANING = `let downloaded = false;
self.onmessage = event => {
  const request = event.data;
  if (!request.base) return postMessage({ type: 'error', message: 'No base URL.' });
  if (request.type === 'check') postMessage({ type: 'status', downloaded });
  if (request.type === 'download') {
    postMessage({ type: 'progress', loaded: 29, total: 58 });
    setTimeout(() => { downloaded = true; postMessage({ type: 'downloaded' }); }, 400);
  }
  if (request.type === 'search') {
    postMessage({ type: 'preparing' });
    setTimeout(() => postMessage({ type: 'hits', hits: [{ ordinal: ${PSALM_119_105}, similarity: 0.8 }] }), 100);
  }
};`;

test('meaning search downloads only after consent, ranks paraphrases and can be removed', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/meaning.worker*', route => route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_MEANING }));
  await openFind(page);
  const query = "god's word guides where I walk";
  await page.locator('#find-query').fill(query);
  await page.locator('#find-query').press('Enter');
  await expect(page.locator('#find-status')).toContainText(/found|No verses/);
  await expect(page.locator('.find-score').filter({ hasText: 'Meaning' })).toHaveCount(0);

  await openSearchOptions(page);
  const note = page.locator('.meaning-note');
  await expect(note).toContainText('Turn on meaning search');
  await expect(note).toContainText(/about \d+ MB/);
  await note.locator('[data-action="meaning-offer"]').click();
  await expect(page.locator('#meaning-consent-title')).toHaveText('Download meaning search?');
  await expect(page.locator('.meaning-panel')).toContainText('Your searches never leave this device.');
  await expect(page.locator('[data-action="meaning-download"]')).toBeFocused();
  await page.locator('.meaning-panel [data-action="meaning-cancel"]').click();
  await expect(page.locator('#find-status')).toContainText('Meaning search was not downloaded');
  await expect(page.locator('.meaning-panel')).toHaveCount(0);

  await page.locator('[data-action="meaning-offer"]').click();
  await page.locator('[data-action="meaning-download"]').click();
  await expect(page.locator('#meaning-progress')).toHaveAttribute('value', '50');
  await expect(page.locator('#meaning-progress-text')).toHaveText('50%');
  await expect(page.locator('#find-status')).toContainText('Meaning search is ready');
  await expect(page.locator('#find-query')).toBeFocused();
  await expect(note).toContainText('Meaning search is on, private and available offline.');

  await page.locator('#find-query').press('Enter');
  const best = page.locator('.find-result').first();
  await expect(best.locator('h3')).toHaveText('Psalm 119:105 · KJV');
  await expect(best.locator('.find-score')).toContainText('Meaning');
  await expect(best.locator('.find-kind')).toContainText(/related idea/i);
  await expect(page.locator('#find-status')).toContainText('Best match: Psalm 119:105 · KJV.');
  await page.locator('.find-help summary').click();
  await expect(page.locator('.find-diagram')).toContainText('Meaning (optional download)');

  // Kept across visits to Find.
  await page.locator('nav [data-nav="today"]').click();
  await page.locator('nav [data-nav="find"]').click();
  await expect(note).toContainText('Meaning search is on');

  await openSearchOptions(page);
  await page.locator('[data-action="meaning-remove"]').click();
  await expect(page.locator('#find-status')).toHaveText('Meaning search was removed from this device.');
  await expect(note).toContainText('Turn on meaning search');
  expect(errors).toEqual([]);
});

test('meaning search consent passes an accessibility sweep and explains unsupported browsers', async ({ page }) => {
  await page.route('**/meaning.worker*', route => route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_MEANING }));
  await page.setViewportSize({ width: 360, height: 800 });
  await openFind(page);
  await openSearchOptions(page);
  await page.locator('[data-action="meaning-offer"]').click();
  await expect(page.locator('[data-action="meaning-download"]')).toHaveText(/^Download \d+ MB$/);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(300); // let colour transitions finish before measuring contrast
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await axeViolations(page), colorScheme).toEqual([]);
  }
  await page.screenshot({ path: 'verification/find-meaning-consent-360.png', fullPage: true });
  await page.locator('[data-action="meaning-download"]').click();
  await expect(page.locator('#meaning-progress')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await page.locator('[data-action="meaning-cancel"]').click();
  await expect(page.locator('#find-status')).toContainText('Download cancelled');

  await page.addInitScript(() => { delete (window as unknown as { WebAssembly?: unknown }).WebAssembly; });
  await openFind(page);
  await openSearchOptions(page);
  await page.locator('[data-action="meaning-offer"]').click();
  await expect(page.locator('#find-status')).toContainText('Meaning search is not supported in this browser.');
  await expect(page.locator('#find-status')).toHaveClass(/error/);
});

test('find a verse reports a broken search index', async ({ page }) => {
  // A well-formed index with one altered word: only the SHA-256 check can catch it.
  await page.route('**/search/**/meta.json', async route => {
    const meta = await (await route.fetch()).json();
    meta.vocab[meta.vocab.indexOf('lamp')] = 'lamb';
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(meta) });
  });
  await page.goto('./');
  await page.locator('nav [data-nav="find"]').click();
  await page.locator('#find-query').fill('lamp for my feet');
  await page.locator('#find-query').press('Enter');
  await expect(page.locator('#find-status')).toHaveClass(/error/);
  await expect(page.locator('#find-status')).toContainText('integrity check');
  await expect(page.locator('.find-result')).toHaveCount(0);
});

test('find a verse passes an accessibility sweep in light and dark at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.goto('./');
    await page.locator('nav [data-nav="find"]').click();
    await page.locator('#find-query').fill('the Lord is my shepherd');
    await page.locator('#find-query').press('Enter');
    await expect(page.locator('.find-result').first()).toBeVisible();
    await page.locator('.find-result').first().locator('.find-context summary').click();
    await page.locator('.find-help summary').click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await axeViolations(page), colorScheme).toEqual([]);
    await page.screenshot({ path: `verification/find-360-${colorScheme}.png`, fullPage: true });
  }
});

test('topics can be browsed or asked for and keep their curated order', async ({ page }) => {
  await openFind(page);
  await expect(page.locator('.find-topics summary')).toHaveText('Browse topics');
  await page.locator('.find-topics summary').click();
  await expect(page.locator('.find-topics .chip')).toHaveCount(29);
  await page.locator('.find-topics [data-find-query="verses about anxiety and worry"]').click();
  await expect(page.locator('#find-query')).toHaveValue('verses about anxiety and worry');
  await expect(page.locator('.find-result').first().locator('h3')).toHaveText('Philippians 4:6–7 · KJV');
  await expect(page.locator('.find-result').first()).toContainText('Topic');
  await expect(page.locator('.find-topics [data-find-query="verses about anxiety and worry"]')).toBeFocused();
  await expect(page.locator('.find-topics')).toHaveAttribute('open', '');
  expect(await page.locator('.find-result').count()).toBeGreaterThan(6);
  await page.locator('#find-query').fill('verses for when I am afraid');
  await page.locator('#find-query').press('Enter');
  await expect(page.locator('.find-result').first()).toContainText('Topic');
  await expect(page.locator('#find-query')).toBeFocused();
});

for (const width of [360, 1440]) {
  test(`repeated topic selections keep results below topics without moving focus or scrolling at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route('**/meaning.worker*', route => route.fulfill({ contentType: 'text/javascript', body: FAKE_MEANING }));
    await openFind(page);
    if (width === 360) await page.addStyleTag({ content: '.header { position: sticky; top: 0; z-index: 5; background: var(--cp-bg); }' });
    await openSearchOptions(page);
    await page.locator('[data-action="meaning-offer"]').click();
    await page.locator('[data-action="meaning-download"]').click();
    await expect(page.locator('.meaning-note')).toContainText('Meaning search is on');
    await page.locator('.find-options summary').click();
    await page.locator('.find-topics summary').click();
    for (const [index, [query, reference]] of [
      ['anxiety and worry', 'Philippians 4:6–7'],
      ['fear', 'Isaiah 41:10'],
      ['peace', 'John 14:27'],
      ['peace', 'John 14:27'],
    ].entries()) {
      const topic = page.locator(`.find-topics [data-find-query="verses about ${query}"]`);
      await topic.scrollIntoViewIfNeeded();
      if (index === 1) await topic.focus();
      const before = await page.evaluate(() => scrollY);
      if (index === 1) await page.keyboard.press('Enter');
      else await topic.click();
      await expect(page.locator('#find-status')).toContainText(`Best match: ${reference} · KJV.`);
      const position = await page.locator('.find-topics').evaluate(node => ({
        topicsBottom: node.getBoundingClientRect().bottom,
        resultsTop: document.querySelector('.find-result')!.getBoundingClientRect().top,
        beforeResults: Boolean(node.compareDocumentPosition(document.querySelector('.find-results')!) & Node.DOCUMENT_POSITION_FOLLOWING),
        optionsBeforeTopics: Boolean(document.querySelector('.find-options')!.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING),
      }));
      expect(position.beforeResults).toBe(true);
      expect(position.optionsBeforeTopics).toBe(true);
      expect(position.resultsTop).toBeGreaterThan(position.topicsBottom);
      await expect(topic).toBeFocused();
      expect(Math.abs(await page.evaluate(() => scrollY) - before)).toBeLessThan(2);
      await expect(page.locator('.find-topics')).toHaveAttribute('open', '');
    }
    await page.keyboard.press('Tab');
    await expect(page.locator('.find-topics [data-find-query="verses about grief and comfort"]')).toBeFocused();
  });
}

test('a late topic search cannot move focus from a newer typed query', async ({ page }) => {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/kjv/PHI-4.json', async route => { await waiting; await route.continue(); });
  await openFind(page);
  await page.locator('.find-topics summary').click();
  const started = page.waitForRequest('**/kjv/PHI-4.json');
  await page.locator('.find-topics [data-find-query="verses about anxiety and worry"]').click();
  await started;
  await page.locator('#find-query').fill('Romans 8:28');
  await page.locator('#find-query').press('Enter');
  await expect(page.locator('#find-status')).toContainText('Best match: Romans 8:28');
  release();
  await page.waitForLoadState('networkidle');
  await expect(page.locator('#find-query')).toBeFocused();
  await expect(page.locator('.find-result').first().locator('h3')).toHaveText('Romans 8:28 · KJV');
});

test('background live detections do not scroll back to an offscreen focused result', async ({ page }) => {
  await page.addInitScript(FAKE_SPEECH);
  await openFind(page);
  await page.locator('[data-action="live-start"]').click();
  await page.locator('[data-action="live-agree"]').click();
  await expect(page.locator('#live-time')).toHaveText(/^00:0\d$/u);
  await page.locator('.find-topics summary').click();
  await page.locator('.find-topics [data-find-query="verses about anxiety and worry"]').click();
  await expect(page.locator('#find-status')).toContainText('Best match: Philippians 4:6–7');
  await page.locator('#find-results-title').focus();
  await page.locator('#find-results-title').evaluate(node => scrollTo(0, node.getBoundingClientRect().top + scrollY + 300));
  await expect(page.locator('#find-results-title')).not.toBeInViewport();
  const before = await page.evaluate(() => scrollY);
  await recognition(page, "window.__recognition.live('Romans eight twenty-eight', true)");
  await expect(page.locator('#find-status')).toHaveText('Heard Romans 8:28 (referenced).');
  await expect(page.locator('#find-results-title')).toBeFocused();
  expect(Math.abs(await page.evaluate(() => scrollY) - before)).toBeLessThan(2);
  await page.locator('[data-action="live-stop"]').click();
});

test('failed topic searches announce the error below topics without stealing focus', async ({ page }) => {
  await page.route('**/search/**/meta.json', route => route.abort());
  await openFind(page);
  await page.locator('.find-topics summary').click();
  await page.locator('.find-topics [data-find-query="verses about anxiety and worry"]').click();
  await expect(page.locator('#find-status')).toHaveClass(/error/);
  await expect(page.locator('#find-status')).not.toBeEmpty();
  await expect(page.locator('#find-status')).toHaveAttribute('role', 'status');
  expect(await page.locator('.find-topics').evaluate(node => Boolean(node.compareDocumentPosition(document.querySelector('#find-status')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await expect(page.locator('.find-topics [data-find-query="verses about anxiety and worry"]')).toBeFocused();
  await expect(page.locator('.find-result')).toHaveCount(0);
});

test('live related suggestions are opt-in, separate from citations and use no unrequested model', async ({ page }) => {
  await page.addInitScript(FAKE_SPEECH);
  await page.route('**/meaning.worker*', route => route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_MEANING }));
  await openFind(page);
  const toggle = page.locator('[data-action="live-related"]');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await page.locator('[data-action="live-start"]').click();
  await page.locator('[data-action="live-agree"]').click();
  await expect(page.locator('#live-time')).toHaveText(/^00:0\d$/u);
  await recognition(page, "window.__recognition.live('Romans eight twenty-eight', true)");
  await expect(page.locator('#live-list li')).toContainText('Romans 8:28');
  await expect(page.locator('#live-related-results')).toBeEmpty();

  await toggle.click();
  await recognition(page, "window.__recognition.live('verses about anxiety', true)");
  const suggestions = page.getByRole('list', { name: 'Related verse suggestions' });
  await expect(suggestions.locator('li')).not.toHaveCount(0);
  expect(await suggestions.locator('li').count()).toBeLessThanOrEqual(3);
  await expect(suggestions).toContainText('Topic selection');
  await expect(suggestions).not.toContainText('Meaning (related idea)');
  await expect(suggestions.locator('blockquote').first()).not.toBeEmpty();
  await expect(page.locator('#live-related-results')).toContainText('not quotations');
  await expect(page.locator('.meaning-note')).toContainText('Turn on meaning search');
  await expect(page.locator('.find-history')).toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('.live-panel').screenshot({ path: 'verification/live-related-panel.png' });

  await suggestions.locator('button').first().click();
  await expect(page.locator('.find-result').first()).toBeVisible();
  await expect(page.locator('#find-results-title')).toBeFocused();
  await expect(page.locator('.find-history')).not.toContainText('verses about anxiety');
  await toggle.click();
  await expect(page.locator('#live-related-results')).toBeEmpty();
  await expect(page.locator('#live-list li')).toContainText('Romans 8:28');
  await page.locator('[data-action="live-stop"]').click();
});

test('live suggestions use downloaded meaning search without treating related verses as quotes', async ({ page }) => {
  await page.addInitScript(FAKE_SPEECH);
  const john = loadIndex().table.ordinal('JOH', 3, 16)!;
  const worker = FAKE_MEANING
    .replace("postMessage({ type: 'preparing' });", "console.info('meaning search started: ' + request.query); postMessage({ type: 'preparing' });")
    .replace(`ordinal: ${PSALM_119_105}`, `ordinal: request.query === 'John 3:16' ? ${john} : ${PSALM_119_105}`);
  await page.route('**/meaning.worker*', route => route.fulfill({ status: 200, contentType: 'text/javascript', body: worker }));
  await openFind(page);
  await openSearchOptions(page);
  await page.locator('[data-action="meaning-offer"]').click();
  await page.locator('[data-action="meaning-download"]').click();
  await expect(page.locator('.meaning-note')).toContainText('Meaning search is on');
  await page.locator('[data-action="live-related"]').click();
  await page.locator('[data-action="live-start"]').click();
  await page.locator('[data-action="live-agree"]').click();
  await expect(page.locator('#live-time')).toHaveText(/^00:0\d$/u);
  const searching = page.waitForEvent('console', message => message.text() === 'meaning search started: arrogance comes before a downfall');
  await recognition(page, "window.__recognition.live('arrogance comes before a downfall', true)");
  await searching;
  // Live and manual searches share one worker; their replies must not get mixed up.
  await page.locator('#find-query').fill('John 3:16');
  await page.locator('#find-query').press('Enter');
  const suggestions = page.getByRole('list', { name: 'Related verse suggestions' });
  await expect(suggestions).toContainText('Psalm 119:105');
  await expect(suggestions).toContainText('Meaning (related idea)');
  await expect(page.locator('#live-list')).not.toContainText('Psalm 119:105');
  await expect(page.locator('#find-status')).toContainText('Best match: John 3:16 · KJV.');
  await expect(page.locator('.find-result').filter({ hasText: 'Psalm 119:105' })).toHaveCount(0);
  await expect(page.locator('.find-history')).not.toContainText('arrogance comes before a downfall');
  await page.locator('[data-action="live-stop"]').click();
});

test('slow related meaning cannot delay citations or restore suggestions after switching them off', async ({ page }) => {
  await page.addInitScript(FAKE_SPEECH);
  const worker = FAKE_MEANING
    .replace("postMessage({ type: 'preparing' });", "console.info('meaning started'); postMessage({ type: 'preparing' });")
    .replace("setTimeout(() => postMessage({ type: 'hits', hits:", "setTimeout(() => { console.info('meaning finished'); postMessage({ type: 'hits', hits:")
    .replace('}), 100);', '}); }, 1500);');
  await page.route('**/meaning.worker*', route => route.fulfill({ status: 200, contentType: 'text/javascript', body: worker }));
  await openFind(page);
  await openSearchOptions(page);
  await page.locator('[data-action="meaning-offer"]').click();
  await page.locator('[data-action="meaning-download"]').click();
  await expect(page.locator('.meaning-note')).toContainText('Meaning search is on');
  await page.locator('[data-action="live-related"]').click();
  await page.locator('[data-action="live-start"]').click();
  await page.locator('[data-action="live-agree"]').click();
  await expect(page.locator('#live-time')).toHaveText(/^00:0\d$/u);
  const started = page.waitForEvent('console', message => message.text() === 'meaning started');
  const finished = page.waitForEvent('console', message => message.text() === 'meaning finished');
  await recognition(page, "window.__recognition.live('arrogance comes before a downfall', true)");
  await started;
  await page.locator('[data-action="live-related"]').click();
  await recognition(page, "window.__recognition.live('Romans eight twenty-eight', true)");
  await expect(page.locator('#live-list')).toContainText('Romans 8:28', { timeout: 1000 });
  await finished;
  await expect(page.locator('#live-related-results')).toBeEmpty();
  await page.locator('[data-action="live-stop"]').click();
});

test('meaning failures are visible while keyword search and live citations keep working', async ({ page }) => {
  await page.addInitScript(FAKE_SPEECH);
  const worker = FAKE_MEANING.replace(`{ type: 'hits', hits: [{ ordinal: ${PSALM_119_105}, similarity: 0.8 }] }`, "{ type: 'error', message: 'Meaning search is unavailable. Showing wording matches instead.' }");
  await page.route('**/meaning.worker*', route => route.fulfill({ status: 200, contentType: 'text/javascript', body: worker }));
  await openFind(page);
  await openSearchOptions(page);
  await page.locator('[data-action="meaning-offer"]').click();
  await page.locator('[data-action="meaning-download"]').click();
  await expect(page.locator('.meaning-note')).toContainText('Meaning search is on');
  await page.locator('#find-query').fill('lamp for my feet');
  await page.locator('#find-query').press('Enter');
  await expect(page.locator('#find-status')).toContainText('Meaning search is unavailable');
  await expect(page.locator('#find-status')).toHaveClass(/error/);
  await expect(page.locator('.find-result').first().locator('h3')).toHaveText('Psalm 119:105 · KJV');
  await page.locator('[data-action="live-related"]').click();
  await page.locator('[data-action="live-start"]').click();
  await page.locator('[data-action="live-agree"]').click();
  await expect(page.locator('#live-time')).toHaveText(/^00:0\d$/u);
  await recognition(page, "window.__recognition.live('Romans eight twenty-eight', true)");
  await expect(page.locator('#live-list')).toContainText('Romans 8:28');
  await expect(page.locator('#live-related-results')).toContainText('Meaning search is unavailable');
  await page.locator('[data-action="live-stop"]').click();
});

test('live mode lists verses quoted or referenced while listening', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(FAKE_SPEECH);
  await page.setViewportSize({ width: 360, height: 800 });
  await openFind(page);
  await page.locator('[data-action="live-start"]').click();
  await expect(page.locator('#live-consent-title')).toHaveText('Listen live with the browser speech service?');
  await expect(page.locator('.live-panel')).toContainText('In Chrome, audio goes to Google.');
  await expect(page.locator('[data-action="live-agree"]')).toBeFocused();
  await page.locator('[data-action="live-cancel"]').click();
  await expect(page.locator('#find-status')).toHaveText('Live listening was not started.');
  await expect(page.locator('[data-action="live-start"]')).toBeFocused();

  await page.locator('[data-action="live-start"]').click();
  await page.locator('[data-action="live-agree"]').click();
  const stop = page.locator('[data-action="live-stop"]');
  await expect(stop).toBeFocused();
  await expect(page.locator('.live-panel')).toContainText('Listening live');
  await expect(page.locator('.live-panel')).toContainText('audio is never stored');
  await expect(page.locator('#live-time')).toHaveText(/^00:0\d$/u);
  await expect(page.locator('.live-empty')).toBeVisible();
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(300); // let colour transitions finish before measuring contrast
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await axeViolations(page), colorScheme).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await recognition(page, "window.__recognition.live('we all know the verse for God so')");
  await expect(page.locator('#live-heard')).toHaveText('Hearing: “we all know the verse for God so”');
  await recognition(page, "window.__recognition.live('we all know the verse for God so loved the world that he gave his one and only son', true)");
  await expect(page.locator('#live-list li').first()).toContainText('John 3:16');
  await expect(page.locator('#live-list li').first()).toContainText('Quoted');
  await expect(page.locator('#find-status')).toHaveText('Heard John 3:16 (quoted).');
  await expect(stop).toBeFocused();
  await recognition(page, "window.__recognition.live('please turn with me to Romans eight twenty-eight', true)");
  await expect(page.locator('#live-list li').first()).toContainText('Romans 8:28');
  await expect(page.locator('#live-list li').first()).toContainText('Referenced');
  await expect(page.locator('#live-list li')).toHaveCount(2);
  // The service stops by itself now and then; live mode carries on.
  await recognition(page, 'window.__recognition.onend()');
  await recognition(page, "window.__recognition.live('the Lord is my shepherd I shall not want', true)");
  await expect(page.locator('#live-list li')).toHaveCount(3);
  await page.screenshot({ path: 'verification/find-live-360.png', fullPage: true });

  await page.locator('[data-action="find-voice"]').click();
  await expect(page.locator('#find-status')).toContainText('Stop live listening first');
  await stop.click();
  await expect(page.locator('#find-status')).toHaveText('Live listening stopped. 3 verses heard.');
  await expect(page.locator('[data-action="live-start"]')).toBeFocused();
  await expect(page.locator('#live-list li')).toHaveCount(3);
  await page.locator('[data-live-show="1"]').click();
  await expect(page.locator('#find-query')).toHaveValue('Romans 8:28');
  await expect(page.locator('.find-result').first().locator('h3')).toHaveText('Romans 8:28 · KJV');
  await page.locator('[data-action="live-clear"]').click();
  await expect(page.locator('#live-list')).toHaveCount(0);
  await expect(page.locator('#find-status')).toHaveText('The list of heard verses was cleared.');

  await page.locator('[data-action="live-start"]').click();
  await page.locator('[data-action="live-agree"]').click();
  await expect(stop).toBeVisible();
  await page.locator('nav [data-nav="today"]').click();
  await page.locator('nav [data-nav="find"]').click();
  await expect(page.locator('[data-action="live-start"]')).toBeVisible();

  await recognition(page, 'window.__recognition = null');
  await page.locator('[data-action="live-start"]').click();
  await page.locator('[data-action="live-agree"]').click();
  await expect.poll(() => recognition(page, 'Boolean(window.__recognition)')).toBe(true);
  await recognition(page, "window.__recognition.fail('not-allowed')");
  await expect(page.locator('#find-status')).toContainText('Microphone access is blocked');
  await expect(page.locator('#find-status')).toHaveClass(/error/);
  await expect(page.locator('[data-action="live-start"]')).toBeFocused();
  expect(errors).toEqual([]);
});

test('live mode explains when the browser has no speech service', async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
    delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
  });
  await openFind(page);
  await page.locator('[data-action="live-start"]').click();
  await expect(page.locator('#find-status')).toContainText('Choose private voice in Settings to listen live on this device.');
  await expect(page.locator('#find-status')).toHaveClass(/error/);
});

test.describe('private live mode', () => {
  test.use({ permissions: ['microphone'] });
  const LIVE_WHISPER = FAKE_WHISPER.replace('a lamp unto my feet', 'your word is a lamp to my feet and a light to my path [BLANK_AUDIO]');

  test('needs private voice first, then listens on this device without sending audio', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const network: string[] = [];
    page.on('request', request => { if (!request.url().startsWith('http://127.0.0.1')) network.push(request.url()); });
    await page.route('**/whisper.worker*', route => route.fulfill({ status: 200, contentType: 'text/javascript', body: LIVE_WHISPER }));
    await page.addInitScript(WAVEFORM_INPUT);
    await openFind(page);
    await preferences(page);
    await page.locator('#voice').selectOption('tiny');
    await closePreferences(page);
    await expect(page.locator('.live-panel')).toContainText('It uses private voice on this device.');
    await page.locator('[data-action="live-start"]').click();
    await expect(page.locator('#find-status')).toContainText('Live listening on this device needs private voice');
    await expect(page.locator('[data-action="voice-download"]')).toBeFocused();
    await page.locator('[data-action="voice-download"]').click();
    await expect(page.locator('#find-status')).toContainText('Private voice is ready');

    await page.locator('[data-action="live-start"]').click();
    await expect(page.locator('#find-status')).toHaveText('Live listening on this device. Verses that are quoted or referenced will appear below.');
    await expect(page.locator('#live-consent-title')).toHaveCount(0);
    await expect(page.getByLabel('Microphone input level')).toBeVisible();
    expect((await waveformResources(page)).requests).toBe(1);
    await page.waitForTimeout(600);
    await page.locator('[data-action="live-stop"]').click();
    await expect(page.locator('#find-status')).toHaveText('Live listening stopped. 1 verse heard.');
    await expect(page.locator('#live-list li')).toHaveCount(1);
    await expect(page.locator('#live-list li').first()).toContainText('Psalm 119:105');
    await expect(page.locator('#live-list li').first()).not.toContainText('BLANK');
    await expect.poll(() => waveformResources(page)).toEqual({ requests: 1, contexts: 2, tracksEnded: true, contextsClosed: true });
    expect(network).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('reports a blocked microphone', async ({ page }) => {
    await page.route('**/whisper.worker*', route => route.fulfill({ status: 200, contentType: 'text/javascript', body: LIVE_WHISPER }));
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
    });
    await openFind(page);
    await preferences(page);
    await page.locator('#voice').selectOption('tiny');
    await closePreferences(page);
    await page.locator('[data-action="live-start"]').click();
    await page.locator('[data-action="voice-download"]').click();
    await expect(page.locator('#find-status')).toContainText('Private voice is ready');
    await page.locator('[data-action="live-start"]').click();
    await expect(page.locator('#find-status')).toContainText('Microphone access is blocked');
    await expect(page.locator('#find-status')).toHaveClass(/error/);
    await expect(page.locator('[data-action="live-start"]')).toBeFocused();
  });
});
