import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, webkit, devices, AxeBuilder, startServer, tap, tapConfirm } from './support.mjs';

const { server, url } = await startServer();
const button = (page, name) => page.getByRole('button', { name, exact: true });
const saved = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('gym-tracker-v1')));
const text = (page, id) => page.locator(`#${id}`).innerText();

async function openTimer(page) {
  await tap(button(page, 'Ajastin'));
  await page.getByRole('heading', { name: 'Ajastin', exact: true }).waitFor();
}
// Creates a sequence; each interval is [label, minutes, seconds].
async function createSequence(page, { name = '', repeats = '1', intervals }) {
  await tap(page.locator('[data-key="timernew"]'));
  if (name) await page.locator('[data-key="tf-name"]').fill(name);
  await page.locator('[data-key="tf-repeats"]').fill(repeats);
  for (const [n, [label, min, sec]] of intervals.entries()) {
    if (n > 0) await tap(page.locator('[data-key="timer-add"]'));
    await page.locator(`[data-key="tl-${n}"]`).fill(label);
    await page.locator(`[data-key="tm-${n}"]`).fill(min);
    await page.locator(`[data-key="ts-${n}"]`).fill(sec);
  }
  await tap(page.locator('[data-key="timer-save"]'));
}

try {
  for (const [name, engine, device] of [['chromium', chromium, 'Pixel 7'], ['webkit', webkit, 'iPhone 14']]) {
    const browser = await engine.launch();
    try {
      await test(`${name}: interval timer`, async (t) => {
        const run = async (title, work) => t.test(title, { timeout: 60000 }, async () => {
          const context = await browser.newContext({ ...devices[device], reducedMotion: 'reduce', serviceWorkers: 'block' });
          const page = await context.newPage();
          page.setDefaultTimeout(8000);
          const errors = [];
          page.on('pageerror', (e) => errors.push(e.message));
          page.on('console', (m) => { if (/Content Security Policy|violat/i.test(m.text())) errors.push(m.text()); });
          try { await page.goto(url); await page.locator('h1').waitFor(); await work(page); assert.deepEqual(errors, []); }
          finally { await context.close(); }
        });

        await run('Ajastin replaces Tilastot on home, Tilastot lives under Historia and returns there', async (page) => {
          assert.equal(await button(page, 'Tilastot').count(), 0);
          assert.equal(await page.locator('[data-key="timer-top"] svg.icon').count(), 1, 'the Ajastin button has an icon');
          await openTimer(page);
          await tap(button(page, 'Harjoituksiin'));
          await tap(button(page, 'Historia'));
          await tap(button(page, 'Tilastot'));
          await page.getByRole('heading', { name: 'Tilastot', exact: true }).waitFor();
          await tap(button(page, 'Historiaan'));
          await page.getByRole('heading', { name: 'Historia', exact: true }).waitFor();
        });

        await run('unnamed sequences become Sarja 1, 2, 3, are saved and untouched elsewhere', async (page) => {
          await openTimer(page);
          assert.equal(await page.getByText('Ei vielä ajastinsarjoja').count(), 1);
          for (let n = 0; n < 3; n++) await createSequence(page, { repeats: '2', intervals: [['Juoksu', '1', ''], ['Kävely', '', '30']] });
          assert.deepEqual(await page.locator('.timer-item h2').allInnerTexts(), ['Sarja 1', 'Sarja 2', 'Sarja 3']);
          const after = await saved(page);
          assert.deepEqual(after.timers.map((x) => x.name), ['Sarja 1', 'Sarja 2', 'Sarja 3']);
          assert.deepEqual(after.timers[0].intervals.map((i) => [i.label, i.seconds]), [['Juoksu', 60], ['Kävely', 30]]);
          assert.equal(after.timers[0].repeats, 2);
          const { timers, ...rest } = after;
          assert.deepEqual([rest.history, rest.session, rest.customExercises], [[], null, []], 'timers do not touch training data');
          // A deleted number is reused, and a named sequence keeps its name.
          await tapConfirm(page.getByRole('button', { name: 'Poista: Sarja 2', exact: true }));
          await createSequence(page, { intervals: [['', '', '10']] });
          await createSequence(page, { name: 'Mäki', intervals: [['', '', '10']] });
          assert.deepEqual(await page.locator('.timer-item h2').allInnerTexts(), ['Sarja 1', 'Sarja 3', 'Sarja 2', 'Mäki']);
          // An interval without an explanation is shown as Intervalli N.
          assert.match(await page.locator('.timer-item').nth(2).innerText(), /Intervalli 1 · 10 s/);
        });

        await run('the editor explains invalid input and keeps the draft', async (page) => {
          await openTimer(page);
          await tap(page.locator('[data-key="timernew"]'));
          await tap(page.locator('[data-key="timer-save"]'));
          await page.getByRole('alert').filter({ hasText: 'kesto on 0 sekuntia' }).waitFor();
          await page.locator('[data-key="ts-0"]').fill('75');
          await tap(page.locator('[data-key="timer-save"]'));
          await page.getByRole('alert').filter({ hasText: 'ei kelpaa' }).waitFor();
          await page.locator('[data-key="ts-0"]').fill('20');
          await page.locator('[data-key="tf-repeats"]').fill('0');
          await tap(page.locator('[data-key="timer-save"]'));
          await page.getByRole('alert').filter({ hasText: 'Kierrosten määrä' }).waitFor();
          assert.equal(await page.locator('[data-key="ts-0"]').inputValue(), '20');
          assert.equal((await saved(page))?.timers, undefined);
        });

        await run('a run shows the repeat number, advances, finishes and can restart', async (page) => {
          await openTimer(page);
          await createSequence(page, { repeats: '2', intervals: [['Sprintti', '', '1'], ['Lepo', '', '1']] });
          await tap(button(page, 'Käynnistä: Sarja 1'));
          assert.match(await text(page, 'trun-round'), /Kierros 1\/2/i);
          assert.equal(await text(page, 'trun-label'), 'Sprintti');
          assert.equal(await page.locator('#trun-index').count(), 0, 'no repeated interval counter');
          assert.equal(await text(page, 'trun-next'), 'Seuraavaksi - Lepo');
          assert.ok(await page.locator('#trun-round').evaluate((el) => parseFloat(getComputedStyle(el).fontSize)) >= 36, 'the round text is large');
          const [stop, pause] = await Promise.all([button(page, 'Lopeta'), button(page, 'Tauko')].map(async (b) => ({ box: await b.boundingBox(), radius: await b.evaluate((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius)) })));
          for (const { box, radius } of [stop, pause]) {
            assert.ok(Math.abs(box.width - box.height) <= 2 && box.width >= 100, `big square button, got ${box.width}x${box.height}`);
            assert.ok(radius >= 16 && radius < box.width / 2, `rounded square, radius ${radius}`);
          }
          await page.waitForFunction(() => /Kierros 2\/2/i.test(document.getElementById('trun-round')?.textContent ?? ''), null, { timeout: 6000 });
          await page.locator('.timer-label', { hasText: '2 kierrosta tehty' }).waitFor({ timeout: 8000 });
          assert.match(await page.locator('#live').innerText(), /Ajastin valmis/);
          await tap(button(page, 'Aloita alusta'));
          assert.match(await text(page, 'trun-round'), /Kierros 1\/2/i);
          assert.equal(await text(page, 'trun-next'), 'Seuraavaksi - Lepo');
          await tapConfirm(button(page, 'Lopeta'));
          await page.getByRole('heading', { name: 'Ajastin', exact: true }).waitFor();
        });

        await run('the next interval tracks transitions, round wrap, pause, reload and the final interval', async (page) => {
          const now = new Date();
          await page.clock.install({ time: now });
          await page.clock.pauseAt(new Date(now.getTime() + 10000));
          await page.reload();
          await openTimer(page);
          await createSequence(page, { repeats: '2', intervals: [['Työ', '', '20'], ['', '', '20'], ['Lepo', '', '20']] });
          const before = await saved(page);
          const rawBefore = await page.evaluate(() => localStorage.getItem('gym-tracker-v1'));
          await tap(button(page, 'Käynnistä: Sarja 1'));
          assert.equal(await text(page, 'trun-label'), 'Työ');
          assert.equal(await text(page, 'trun-next'), 'Seuraavaksi - Intervalli 2');
          const nextNode = await page.locator('#trun-next').elementHandle();
          await page.clock.runFor(20000);
          assert.equal(await text(page, 'trun-label'), 'Intervalli 2');
          assert.equal(await text(page, 'trun-next'), 'Seuraavaksi - Lepo');
          assert.equal(await nextNode.evaluate((el) => el === document.getElementById('trun-next')), true, 'ticks update the existing node');
          await tap(button(page, 'Tauko'));
          await page.clock.runFor(60000);
          assert.equal(await text(page, 'trun-label'), 'Intervalli 2');
          assert.equal(await text(page, 'trun-next'), 'Seuraavaksi - Lepo');
          await page.reload();
          assert.equal(await text(page, 'trun-next'), 'Seuraavaksi - Lepo');
          await tap(button(page, 'Jatka'));
          await page.clock.runFor(20000);
          assert.equal(await text(page, 'trun-label'), 'Lepo');
          assert.equal(await text(page, 'trun-next'), 'Seuraavaksi - Työ');
          await page.clock.runFor(600);
          assert.match(await page.locator('#live').innerText(), /Seuraavaksi - Työ/);
          await page.clock.runFor(19400);
          assert.equal(await text(page, 'trun-round'), 'Kierros 2/2');
          assert.equal(await text(page, 'trun-next'), 'Seuraavaksi - Intervalli 2');
          await page.clock.runFor(40000);
          assert.equal(await text(page, 'trun-label'), 'Lepo');
          assert.equal(await page.locator('#trun-next').isVisible(), false);
          assert.equal(await page.locator('#trun-next').textContent(), '');
          await page.clock.runFor(20000);
          await page.locator('[aria-label="Ajastin valmis"]').waitFor();
          assert.equal(await page.locator('#trun-next').count(), 0);
          assert.deepEqual(await saved(page), before);
          assert.equal(await page.evaluate(() => localStorage.getItem('gym-tracker-v1')), rawBefore);
        });

        await run('Ohita jumps to the next interval, also while paused, and finishes on the last one', async (page) => {
          await openTimer(page);
          await createSequence(page, { repeats: '2', intervals: [['Työ', '', '20'], ['Lepo', '', '20']] });
          await tap(button(page, 'Käynnistä: Sarja 1'));
          assert.equal(await text(page, 'trun-label'), 'Työ');
          await tap(button(page, 'Ohita'));
          assert.equal(await text(page, 'trun-label'), 'Lepo');
          assert.equal(await text(page, 'trun-time'), '0:20');
          await tap(button(page, 'Tauko'));
          await tap(button(page, 'Ohita'));
          assert.equal(await text(page, 'trun-round'), 'Kierros 2/2');
          assert.equal(await text(page, 'trun-label'), 'Työ');
          await tap(button(page, 'Jatka'));
          await tap(button(page, 'Ohita'));
          await tap(button(page, 'Ohita'));
          await page.locator('[aria-label="Ajastin valmis"]').waitFor();
        });

        await run('single-interval repeats preview the same escaped name, but a final interval has no next', async (page) => {
          await openTimer(page);
          const label = '<img src=x onerror=alert(1)>';
          await createSequence(page, { name: 'Toistuva', repeats: '2', intervals: [[label, '1', '']] });
          await tap(button(page, 'Käynnistä: Toistuva'));
          assert.equal(await text(page, 'trun-label'), label);
          assert.equal(await text(page, 'trun-next'), `Seuraavaksi - ${label}`);
          assert.equal(await page.locator('.timer-card img').count(), 0);
          await tapConfirm(button(page, 'Lopeta'));
          await createSequence(page, { name: 'Viimeinen', intervals: [['', '1', '']] });
          await tap(button(page, 'Käynnistä: Viimeinen'));
          assert.equal(await text(page, 'trun-label'), 'Intervalli 1');
          assert.equal(await page.locator('#trun-next').isVisible(), false);
        });

        await run('pause freezes the clock, stop asks first, reload restores the run', async (page) => {
          await openTimer(page);
          await createSequence(page, { name: 'Pitkä', repeats: '3', intervals: [['Työ', '1', '']] });
          await tap(button(page, 'Käynnistä: Pitkä'));
          await tap(button(page, 'Tauko'));
          assert.equal(await text(page, 'trun-next'), 'Seuraavaksi - Työ');
          const frozen = await text(page, 'trun-time');
          await page.waitForTimeout(1600);
          assert.equal(await text(page, 'trun-time'), frozen);
          assert.equal(await text(page, 'trun-next'), 'Seuraavaksi - Työ');
          await tap(button(page, 'Jatka'));
          await page.reload();
          await page.getByRole('heading', { name: 'Pitkä', exact: true }).waitFor();
          assert.match(await text(page, 'trun-round'), /Kierros 1\/3/i);
          assert.equal(await text(page, 'trun-next'), 'Seuraavaksi - Työ');
          await tapConfirm(button(page, 'Lopeta'), false);
          assert.equal(await page.locator('#trun-time').count(), 1, 'cancelling the confirm keeps the run');
          await tapConfirm(button(page, 'Lopeta'));
          await page.reload();
          await openTimer(page);
          await page.locator('.timer-item').waitFor();
          assert.equal(await page.locator('#trun-time').count(), 0, 'a stopped run is not restored');
          assert.equal((await saved(page)).history.length, 0, 'runs are not logged to history');
        });

        await run('Työ and Lepo add named intervals; Tee oletus changes and persists their durations', async (page) => {
          const flat = async (key) => (await page.locator(`[data-key="${key}"]`).innerText()).replace(/\s+/g, ' ');
          await openTimer(page);
          await tap(page.locator('[data-key="timernew"]'));
          assert.equal(await flat('timer-work'), 'Työ 0:30');
          assert.equal(await flat('timer-rest'), 'Lepo 0:15');
          const xs = await Promise.all(['timer-work', 'timer-add', 'timer-rest'].map(async (k) => (await page.locator(`[data-key="${k}"]`).boundingBox()).x));
          assert.deepEqual([...xs].sort((a, b) => a - b), xs, 'Työ, Lisää intervalli, Lepo from left to right');
          assert.equal(await page.locator('[data-key="tdef-0"]').isVisible(), false, 'Tee oletus only shows for Työ/Lepo intervals');
          await tap(page.locator('[data-key="timer-work"]'));
          await tap(page.locator('[data-key="timer-rest"]'));
          assert.deepEqual(await Promise.all(['tl-1', 'tm-1', 'ts-1', 'tl-2', 'tm-2', 'ts-2'].map((k) => page.locator(`[data-key="${k}"]`).inputValue())), ['Työ', '', '30', 'Lepo', '', '15']);
          // Tee oletus sits in the lower right corner of the interval box.
          const box = await page.locator('fieldset.timer-fieldset').nth(1).boundingBox(), def = await page.locator('[data-key="tdef-1"]').boundingBox();
          assert.ok(def.x + def.width > box.x + box.width / 2 && def.y > box.y + box.height / 2, 'lower right corner');
          await page.locator('[data-key="ts-1"]').fill('45');
          await tap(page.locator('[data-key="tdef-1"]'));
          assert.equal(await flat('timer-work'), 'Työ 0:45');
          await page.locator('[data-key="tm-2"]').fill('1');
          await page.locator('[data-key="ts-2"]').fill('30');
          await tap(page.locator('[data-key="tdef-2"]'));
          assert.equal(await flat('timer-rest'), 'Lepo 1:30');
          assert.deepEqual((await saved(page)).timerDefaults, { work: 45, rest: 90 });
          await tap(page.locator('[data-key="timer-work"]'));
          assert.equal(await page.locator('[data-key="ts-3"]').inputValue(), '45', 'new Työ intervals use the new default');
          // A blank duration is explained and never saved as a default.
          await page.locator('[data-key="tl-0"]').fill('työ');
          await tap(page.locator('[data-key="tdef-0"]'));
          await page.getByRole('alert').filter({ hasText: 'kesto on 0 sekuntia' }).waitFor();
          assert.deepEqual((await saved(page)).timerDefaults, { work: 45, rest: 90 });
          await page.locator('[data-key="tl-0"]').fill('Juoksu');
          assert.equal(await page.locator('[data-key="tdef-0"]').isVisible(), false, 'renaming hides Tee oletus again');
          // The defaults survive a reload and the sequence itself saves normally.
          await page.locator('[data-key="ts-0"]').fill('20');
          await tap(page.locator('[data-key="timer-save"]'));
          const after = await saved(page);
          assert.deepEqual(after.timers[0].intervals.map((i) => [i.label, i.seconds]), [['Juoksu', 20], ['Työ', 45], ['Lepo', 90], ['Työ', 45]]);
          await page.reload();
          await openTimer(page);
          await tap(page.locator('[data-key="timernew"]'));
          assert.equal(await flat('timer-work'), 'Työ 0:45');
          assert.equal(await flat('timer-rest'), 'Lepo 1:30');
        });

        await run('sequences survive a reload and travel in a backup', async (page) => {
          await openTimer(page);
          await createSequence(page, { name: 'Pysyvä', intervals: [['A', '', '15']] });
          await page.reload();
          await openTimer(page);
          assert.deepEqual(await page.locator('.timer-item h2').allInnerTexts(), ['Pysyvä']);
          const backup = await page.evaluate(async () => {
            const core = await import('./core.js');
            return JSON.parse(JSON.stringify(core.buildBackup(JSON.parse(localStorage.getItem('gym-tracker-v1')))));
          });
          assert.equal(backup.data.timers[0].name, 'Pysyvä');
        });

        await run('timer views have no axe violations or overflow at 320px', async (page) => {
          await page.setViewportSize({ width: 320, height: 640 });
          await openTimer(page);
          await createSequence(page, { name: 'Pitkä nimi '.repeat(5), repeats: '2', intervals: [['Selitys '.repeat(8), '1', '5'], ['Seuraava '.repeat(6), '', '30']] });
          for (const scheme of ['dark', 'light']) {
            await page.emulateMedia({ colorScheme: scheme });
            for (const step of ['list', 'editor', 'run']) {
              if (step === 'editor') { await tap(page.getByRole('button', { name: /^Muokkaa: / })); await page.locator('[data-key="tl-0"]').waitFor(); }
              if (step === 'run') { await tap(page.locator('[data-key="timer-cancel"]')); await tap(page.getByRole('button', { name: /^Käynnistä: / })); }
              if (step === 'run') {
                const hierarchy = await page.locator('.timer-card').evaluate((card) => {
                  const current = card.querySelector('#trun-label'), next = card.querySelector('#trun-next');
                  const currentStyle = getComputedStyle(current), nextStyle = getComputedStyle(next);
                  return {
                    currentSize: parseFloat(currentStyle.fontSize), currentWeight: Number(currentStyle.fontWeight),
                    nextSize: parseFloat(nextStyle.fontSize), nextWeight: Number(nextStyle.fontWeight), nextStyle: nextStyle.fontStyle,
                    below: next.getBoundingClientRect().top >= current.getBoundingClientRect().bottom,
                  };
                });
                assert.ok(hierarchy.currentSize >= 26 && hierarchy.currentSize > hierarchy.nextSize);
                assert.ok(hierarchy.currentWeight >= 700);
                assert.equal(hierarchy.nextWeight, 400);
                assert.equal(hierarchy.nextStyle, 'italic');
                assert.equal(hierarchy.below, true);
              }
              const result = await new AxeBuilder({ page }).analyze();
              assert.deepEqual(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })), [], `${scheme} ${step}`);
              assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${scheme} ${step} overflow`);
            }
            await tapConfirm(button(page, 'Lopeta'));
          }
        });

        await run('YGIG tab: arrow keys, 14 presets, alternation, Vaihto, pause, reload, finite completion, axe and 320px layout', async (page) => {
          await page.setViewportSize({ width: 320, height: 640 });
          const rawBefore = await page.evaluate(() => localStorage.getItem('gym-tracker-v1'));
          await openTimer(page);
          // Arrow key switches from Ajastin to YGIG tab.
          await page.locator('#tab-intervals').focus();
          await page.keyboard.press('ArrowRight');
          await page.locator('#panel-ygig').waitFor();
          assert.equal(await page.locator('#tab-ygig').getAttribute('aria-selected'), 'true');
          assert.deepEqual(
            await page.locator('.ygig-preset').allInnerTexts(),
            ['30 s', '45 s', '60 s', '90 s', '120 s', '3 min', '5 min', '7 min', '10 min', '15 min', '20 min', '30 min', '45 min', '60 min'],
          );
          // Check touch target size (>= 48px) and axe / overflow in Dark and Aurora.
          for (const theme of ['dark', 'aurora']) {
            await page.evaluate((t) => window.TrackerAppearance?.set(t), theme);
            const result = await new AxeBuilder({ page }).analyze();
            assert.deepEqual(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })), [], `ygig ${theme}`);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `ygig ${theme} overflow`);
            const minH = await page.locator('.ygig-preset, .timer-tab').evaluateAll((els) => Math.min(...els.map((el) => el.getBoundingClientRect().height)));
            assert.ok(minH >= 47.5, `ygig touch target height ${minH}`);
          }
          // Run continuous 60 s YGIG with fake clock.
          const now = new Date();
          await page.clock.install({ time: now });
          await page.clock.pauseAt(new Date(now.getTime() + 10000));
          await page.reload();
          await openTimer(page);
          await tap(page.locator('#tab-ygig'));
          await tap(page.locator('[data-key="ygig-60"]'));
          assert.equal(await text(page, 'trun-round'), 'Kierros 1');
          assert.equal(await text(page, 'trun-label'), 'Vuoro 1');
          assert.equal(await text(page, 'trun-next'), 'Seuraavaksi - Vuoro 2');
          assert.equal(await page.locator('[data-key="timer-skip"]').innerText(), 'Vaihto');
          await page.clock.runFor(60000);
          assert.equal(await text(page, 'trun-label'), 'Vuoro 2');
          assert.equal(await text(page, 'trun-next'), 'Seuraavaksi - Vuoro 1');
          assert.equal(await page.locator('.timer-card').getAttribute('data-turn'), '2');
          // Manual skip ("Vaihto") advances to next turn and round.
          await tap(page.locator('[data-key="timer-skip"]'));
          assert.equal(await text(page, 'trun-round'), 'Kierros 2');
          assert.equal(await text(page, 'trun-label'), 'Vuoro 1');
          // Pause and reload survival.
          await tap(button(page, 'Tauko'));
          await page.reload();
          await page.getByRole('heading', { name: 'YGIG 60 s', exact: true }).waitFor();
          assert.equal(await text(page, 'trun-round'), 'Kierros 2');
          await tapConfirm(button(page, 'Lopeta'));
          // Finite YGIG run (2 rounds of 30 s) finishes cleanly.
          await tap(page.locator('#tab-ygig'));
          await tap(page.locator('[data-key="ygig-r-plus"]'));
          await tap(page.locator('[data-key="ygig-r-plus"]'));
          assert.match(await text(page, 'ygig-rounds-status'), /2 kierrosta/);
          await tap(page.locator('[data-key="ygig-30"]'));
          await page.clock.runFor(120000);
          await page.locator('[aria-label="Ajastin valmis"]').waitFor();
          assert.equal(await page.evaluate(() => localStorage.getItem('gym-tracker-v1')), rawBefore, 'YGIG does not touch training data');
        });

        await run('YGIG turn 2 has no axe violations in Dark or Aurora', async (page) => {
          await page.setViewportSize({ width: 320, height: 640 });
          await openTimer(page);
          await tap(page.locator('#tab-ygig'));
          await tap(page.locator('[data-key="ygig-60"]'));
          await tap(page.locator('[data-key="timer-skip"]'));
          assert.equal(await page.locator('.timer-card').getAttribute('data-turn'), '2');
          for (const theme of ['dark', 'aurora']) {
            await page.evaluate((t) => window.TrackerAppearance?.set(t), theme);
            const result = await new AxeBuilder({ page }).analyze();
            assert.deepEqual(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })), [], `ygig turn 2 ${theme}`);
          }
          await tapConfirm(button(page, 'Lopeta'));
        });

        await run('easier timer editor: repeat steppers, quick durations, reorder, duplicate, live summary and progress bar', async (page) => {
          await openTimer(page);
          await tap(page.locator('[data-key="timernew"]'));
          await tap(page.locator('[data-key="tf-rep-plus"]'));
          assert.equal(await page.locator('[data-key="tf-repeats"]').inputValue(), '2');
          await tap(page.locator('[data-key="tq-0-30"]'));
          assert.equal(await page.locator('[data-key="ts-0"]').inputValue(), '30');
          assert.match(await text(page, 'timer-draft-summary'), /1 intervalli · 2 kierrosta · yhteensä 1 min/);
          await page.locator('[data-key="tl-0"]').fill('Työ');
          await tap(page.locator('[data-key="tdup-0"]'));
          assert.equal(await page.locator('[data-key="tl-1"]').inputValue(), 'Työ');
          await page.locator('[data-key="tl-1"]').fill('Lepo');
          await tap(page.locator('[data-key="tq-1-15"]'));
          assert.match(await text(page, 'timer-draft-summary'), /2 intervallia · 2 kierrosta · yhteensä 1 min 30 s/);
          await tap(page.locator('[data-key="tup-1"]'));
          assert.equal(await page.locator('[data-key="tl-0"]').inputValue(), 'Lepo');
          assert.equal(await page.locator('[data-key="tl-1"]').inputValue(), 'Työ');
          await tap(page.locator('[data-key="timer-save"]'));
          await tap(button(page, 'Käynnistä: Sarja 1'));
          assert.equal(await page.locator('#trun-progress').count(), 1);
          await tapConfirm(button(page, 'Lopeta'));
        });

        await run('timer editor guards unsaved changes, syncs repeat steppers, preserves focus and YGIG rounds', async (page) => {
          await openTimer(page);
          await tap(page.locator('[data-key="timernew"]'));
          // Unmodified draft exits immediately without confirmation.
          await tap(page.locator('[data-key="timer-cancel"]'));
          await page.locator('[data-key="timernew"]').waitFor();
          // Live repeat stepper sync when typing directly.
          await tap(page.locator('[data-key="timernew"]'));
          assert.equal(await page.locator('[data-key="tf-rep-minus"]').isDisabled(), true);
          await page.locator('[data-key="tf-repeats"]').fill('5');
          assert.equal(await page.locator('[data-key="tf-rep-minus"]').isDisabled(), false);
          assert.equal(await page.locator('[data-key="tf-rep-plus"]').isDisabled(), false);
          await page.locator('[data-key="tf-repeats"]').fill('99');
          assert.equal(await page.locator('[data-key="tf-rep-plus"]').isDisabled(), true);
          // Reorder boundary keeps focus on the moved interval.
          await tap(page.locator('[data-key="timer-add"]'));
          await page.locator('[data-key="tup-1"]').click();
          assert.equal(await page.evaluate(() => document.activeElement?.dataset?.key), 'tdown-0');
          await page.locator('[data-key="tdown-0"]').click();
          assert.equal(await page.evaluate(() => document.activeElement?.dataset?.key), 'tup-1');
          // Modified draft prompts before discarding.
          await tapConfirm(page.locator('[data-key="timer-cancel"]'), false);
          assert.equal(await page.locator('[data-key="tf-repeats"]').inputValue(), '99');
          await tapConfirm(page.locator('[data-key="timer-cancel"]'));
          await page.locator('[data-key="timernew"]').waitFor();
          // YGIG finite rounds persist across reload and stop restores focus on cancel.
          await tap(page.locator('#tab-ygig'));
          await tap(page.locator('[data-key="ygig-r-plus"]'));
          await tap(page.locator('[data-key="ygig-r-plus"]'));
          await tap(page.locator('[data-key="ygig-60"]'));
          await tapConfirm(button(page, 'Lopeta'), false);
          assert.equal(await page.evaluate(() => document.activeElement?.dataset?.key), 'timer-stop');
          await page.reload();
          await page.getByRole('heading', { name: 'YGIG 60 s', exact: true }).waitFor();
          await tapConfirm(button(page, 'Lopeta'));
          assert.match(await text(page, 'ygig-rounds-status'), /2 kierrosta/);
        });

        await run('timer editor draft survives reload and paused timer shows TAUOLLA badge with axe pass', async (page) => {
          await page.setViewportSize({ width: 320, height: 640 });
          await openTimer(page);
          await tap(page.locator('[data-key="timernew"]'));
          await page.locator('[data-key="tf-name"]').fill('Keskeneräinen');
          await page.locator('[data-key="tf-repeats"]').fill('4');
          await page.locator('[data-key="tl-0"]').fill('Soutu');
          await tap(page.locator('[data-key="tq-0-45"]'));
          await page.reload();
          // Draft restores straight into the timer editor.
          assert.equal(await page.locator('[data-key="tf-name"]').inputValue(), 'Keskeneräinen');
          assert.equal(await page.locator('[data-key="tf-repeats"]').inputValue(), '4');
          assert.equal(await page.locator('[data-key="tl-0"]').inputValue(), 'Soutu');
          assert.equal(await page.locator('[data-key="ts-0"]').inputValue(), '45');
          await tap(page.locator('[data-key="timer-save"]'));
          await tap(button(page, 'Käynnistä: Keskeneräinen'));
          assert.equal(await page.locator('#trun-paused').isVisible(), false);
          await tap(button(page, 'Tauko'));
          assert.equal(await page.locator('#trun-paused').isVisible(), true);
          assert.equal(await text(page, 'trun-paused'), 'TAUOLLA');
          for (const theme of ['dark', 'aurora']) {
            await page.evaluate((t) => window.TrackerAppearance?.set(t), theme);
            const result = await new AxeBuilder({ page }).analyze();
            assert.deepEqual(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })), [], `paused ${theme}`);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `paused ${theme} overflow`);
          }
          await tap(button(page, 'Jatka'));
          assert.equal(await page.locator('#trun-paused').isVisible(), false);
          await tapConfirm(button(page, 'Lopeta'));
        });
      });
    } finally { await browser.close(); }
  }
} finally { server.kill(); }
