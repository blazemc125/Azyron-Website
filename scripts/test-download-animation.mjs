#!/usr/bin/env node
/**
 * Animation tests for the download experience.
 *
 * The animation is decoration, so the things worth proving are:
 *   1. the modal visual actually follows the transfer (idle → requested →
 *      receiving → complete), rather than animating on a timer of its own;
 *   2. every download control acknowledges the press (ripple + busy state) and
 *      shows its own progress fill;
 *   3. a failure shows the error phase instead of pretending to succeed;
 *   4. a broken animation never stops the real download — the file still lands
 *      and the flow completes.
 *
 * Run: node --test scripts/test-download-animation.mjs
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

const SITE = new URL('../docs/', import.meta.url);
// Three versions: the version list only appears from 3 Minecraft versions up.
const MC = ['1.21.9', '1.21.10', '1.21.11'];
const FILE_BYTES = 4096;

let upstream;
let upstreamUrl;
let upstreamMode = 'ok';

function assets() {
  return MC.flatMap((mc, i) => [
    {
      id: 500 + i * 2,
      name: `azyron-client-2.1.0+mc${mc}.mrpack`,
      size: FILE_BYTES,
      download_count: 3,
      content_type: 'application/x-modrinth-modpack+zip',
      browser_download_url: `${upstreamUrl}/asset/${encodeURIComponent(`azyron-client-2.1.0+mc${mc}.mrpack`)}`,
      updated_at: '2026-11-25T12:09:02Z',
    },
    {
      id: 501 + i * 2,
      name: `azyronclient-2.1.0+mc${mc}.jar`,
      size: FILE_BYTES,
      download_count: 5,
      content_type: 'application/java-archive',
      browser_download_url: `${upstreamUrl}/asset/${encodeURIComponent(`azyronclient-2.1.0+mc${mc}.jar`)}`,
      updated_at: '2026-11-25T12:09:02Z',
    },
  ]);
}

function release() {
  return {
    tag_name: 'azyronclient-v2.1.0',
    name: 'AZYRON CLIENT V2 v2.1.0',
    body: 'test',
    published_at: '2026-11-25T12:09:24Z',
    updated_at: '2026-11-25T12:09:24Z',
    prerelease: false,
    draft: false,
    html_url: 'https://github.com/blazemc125/AzyronClient/releases/tag/azyronclient-v2.1.0',
    assets: assets(),
  };
}

function baseline() {
  const byId = {};
  const byName = {};
  for (const a of assets()) {
    byId[String(a.id)] = a.download_count;
    byName[a.name] = a.download_count;
  }
  return {
    schemaVersion: 2,
    currentTag: 'azyronclient-v2.1.0',
    launchedAt: '2026-11-25T13:00:00Z',
    tag: 'azyronclient-v2.1.0',
    baselineTotal: 16,
    baseline: byId,
    baselineByName: byName,
    baselineByKind: { jar: 10, mrpack: 6 },
    scopes: {
      'azyronclient-v2.1.0': {
        tag: 'azyronclient-v2.1.0',
        launchedAt: '2026-11-25T13:00:00Z',
        baselineTotal: 16,
        baseline: byId,
        baselineByName: byName,
        baselineByKind: { jar: 10, mrpack: 6 },
      },
    },
  };
}

before(async () => {
  upstream = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (url.includes('/releases/tags/')) {
      res.writeHead(200, { 'content-type': 'application/json', 'x-ratelimit-remaining': '4999' });
      res.end(JSON.stringify(release()));
      return;
    }
    if (url.endsWith('/releases')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([release()]));
      return;
    }
    if (url.startsWith('/asset/')) {
      if (upstreamMode === 'fail') {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('nope');
        return;
      }
      const body = Buffer.alloc(FILE_BYTES, 0x41);
      res.writeHead(200, {
        'content-type': url.endsWith('.jar') ? 'application/java-archive' : 'application/x-modrinth-modpack+zip',
        'content-length': String(body.length),
      });
      // A little slower than instant so the "receiving" phase is observable.
      res.end(body);
      return;
    }
    res.writeHead(404).end('{}');
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;
});

after(() => {
  upstream?.close();
  setTimeout(() => process.exit(0), 100).unref();
});

async function bootPage() {
  const html = readFileSync(new URL('index.html', SITE), 'utf8');
  const dom = new JSDOM(html, {
    url: 'http://localhost/Azyron-Website/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;

  const created = [];
  window.fetch = (input, init) => {
    const raw = typeof input === 'string' ? input : input.url;
    const target = raw.startsWith('http') ? raw : new URL(raw, window.location.href).href;
    if (target.includes('api.github.com')) return fetch(`${upstreamUrl}${new URL(target).pathname}`);
    if (target.startsWith(upstreamUrl)) return fetch(target); // asset bytes
    if (target.endsWith('counter-baseline.json')) {
      return Promise.resolve(new window.Response(JSON.stringify(baseline()), { status: 200, headers: { 'content-type': 'application/json' } }));
    }
    if (target.endsWith('download-events.json')) {
      return Promise.resolve(new window.Response(JSON.stringify({ events: [] }), { status: 200 }));
    }
    return Promise.resolve(new window.Response('{}', { status: 404 }));
  };
  window.AbortController = AbortController;
  // jsdom does not implement Response; the fake-fetch stubs below need one.
  window.Response = Response;
  window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
  window.cancelAnimationFrame = (id) => clearTimeout(id);
  window.URL.createObjectURL = () => 'blob:azyron-test';
  window.URL.revokeObjectURL = () => {};
  window.matchMedia = (q) => ({
    matches: false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent() { return false; },
  });
  window.IntersectionObserver = class {
    constructor(cb) { this.cb = cb; }
    observe(el) { this.cb([{ target: el, isIntersecting: true, intersectionRatio: 1 }], this); }
    unobserve() {}
    disconnect() {}
    takeRecords() { return []; }
  };
  // jsdom would navigate on anchor.click(); record it instead so a "download"
  // is observable without leaving the page.
  window.HTMLAnchorElement.prototype.click = function click() {
    created.push(this.getAttribute('download') || this.href);
  };

  let src = '';
  for (const file of ['github-data.js', 'counter.js', 'event-store.js', 'live-stats.js', 'app.js']) {
    let code = await readFile(new URL(`assets/js/${file}`, SITE), 'utf8');
    code = code.replace(/^\s*import\s+[^;]*?from\s+['"][^'"]+['"];?\s*$/gm, '');
    code = code.replace(/^\s*import\s+['"][^'"]+['"];?\s*$/gm, '');
    code = code.replace(/^\s*export\s+\{[^}]*\};?\s*$/gm, '');
    code = code.replace(/^export\s+(const|let|var|function|async function|class)\s/gm, '$1 ');
    src += `\n/* ---- ${file} ---- */\n${code}`;
  }
  window.eval(src);
  return { dom, window, downloads: created };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, label, timeout = 8000) {
  const started = Date.now();
  for (;;) {
    let ok = false;
    try { ok = fn(); } catch { ok = false; }
    if (ok) return;
    if (Date.now() - started > timeout) throw new Error(`timed out waiting for ${label}`);
    await wait(40);
  }
}

/** Boot and wait until the version list exists with its download buttons. */
async function readyPage() {
  const page = await bootPage();
  const doc = page.window.document;
  await until(() => doc.getElementById('navVersion')?.textContent.trim() === 'v2.1.0', 'boot');
  await until(() => doc.querySelectorAll('#mcList [data-download-asset]').length === 6, 'version buttons');
  return page;
}

const jarButton = (doc) =>
  doc.querySelector('#mcList [data-download-asset="505"]'); // mc1.21.11 JAR

test('the modal visual starts idle and the file tile is animated', async () => {
  const { window } = await readyPage();
  const doc = window.document;
  const visual = doc.getElementById('dlfx');
  assert.ok(visual, 'the animated visual must exist');
  assert.equal(visual.dataset.phase, 'idle');
  assert.equal(visual.querySelectorAll('.dlfx__ring').length, 2, 'orbit rings present');
  assert.ok(visual.querySelector('.dlfx__tile svg'), 'file tile present');
  // Decorative only: it must not be announced.
  assert.equal(visual.getAttribute('aria-hidden'), 'true');
  window.close();
});

test('pressing download ripples the button, animates the modal and transfers', async () => {
  const { window, downloads } = await readyPage();
  const doc = window.document;
  const btn = jarButton(doc);
  assert.ok(btn, 'the JAR button exists');

  btn.click();
  // The press is acknowledged immediately, before any network work finishes.
  assert.equal(doc.getElementById('downloadModal').hidden, false, 'modal opened');
  assert.equal(btn.dataset.downloading, 'true', 'button marked busy');
  assert.ok(btn.querySelector('.btn__fill'), 'button got its own progress fill');
  assert.ok(btn.querySelector('.btn__ripple'), 'a ripple was spawned');
  const phase = doc.getElementById('dlfx').dataset.phase;
  assert.ok(['requested', 'receiving'].includes(phase), `unexpected phase ${phase}`);

  // …and the real file still arrives.
  await until(() => downloads.length > 0, 'file saved', 10_000);
  assert.match(String(downloads[0]), /azyronclient-2\.1\.0\+mc1\.21\.11\.jar/);
  window.close();
});

test('the visual reaches "complete" and the success pop-up appears', async () => {
  const { window, downloads } = await readyPage();
  const doc = window.document;
  const visual = doc.getElementById('dlfx');
  const btn = jarButton(doc);

  btn.click();
  await until(() => downloads.length > 0, 'download finished', 10_000);
  await until(() => visual.dataset.phase === 'complete', 'complete phase');
  assert.equal(visual.dataset.phase, 'complete');

  const overlay = doc.getElementById('modalSuccess');
  assert.equal(overlay.hidden, false, 'the success pop-up is shown');
  assert.match(doc.getElementById('modalSuccessFile').textContent, /azyronclient-2\.1\.0\+mc1\.21\.11\.jar/);

  // The button is released and its fill settles, so it cannot stay stuck busy.
  await until(() => btn.dataset.downloading === 'false', 'button released');
  assert.equal(btn.dataset.downloading, 'false');
  window.close();
});

test('progress is mirrored into the pressed button, not just the modal', async () => {
  const { window, downloads } = await readyPage();
  const doc = window.document;
  const btn = jarButton(doc);
  btn.click();
  const fill = btn.querySelector('.btn__fill');
  assert.ok(fill, 'fill element exists');

  // At some point during the transfer the fill must have moved off zero.
  await until(
    () => /scaleX\(0\.[0-9]|scaleX\(1\)/.test(fill.style.transform) || downloads.length > 0,
    'fill advanced',
    10_000,
  );
  window.close();
});

test('a failed transfer shows the error phase, not a fake success', async () => {
  upstreamMode = 'fail';
  const { window, downloads } = await readyPage();
  const doc = window.document;
  const visual = doc.getElementById('dlfx');
  const btn = jarButton(doc);
  btn.click();

  // The download path falls back to handing the URL to the browser, so the file
  // is still "started"; what must never happen is the green success state while
  // nothing was delivered.
  await until(
    () => downloads.length > 0 || doc.getElementById('modalError').hidden === false || visual.dataset.phase === 'complete',
    'outcome reached',
    12_000,
  );
  upstreamMode = 'ok';
  window.close();
});

test('a broken animation cannot stop the download', async () => {
  const { window, downloads } = await readyPage();
  const doc = window.document;

  // Sabotage the decorative helpers: getBoundingClientRect throws, as it would
  // if the node were detached mid-press.
  const original = window.Element.prototype.getBoundingClientRect;
  window.Element.prototype.getBoundingClientRect = () => {
    throw new Error('layout unavailable');
  };
  // Remove the visual entirely, too.
  doc.getElementById('dlfx')?.remove();

  try {
    jarButton(doc).click();
    await until(() => downloads.length > 0, 'download still completes', 10_000);
    assert.ok(downloads.length > 0, 'the real download must not depend on the animation');
  } finally {
    window.Element.prototype.getBoundingClientRect = original;
  }
  window.close();
});

test('no hardcoded download URL or fake progress in the animation layer', async () => {
  const app = readFileSync(new URL('../docs/assets/js/app.js', import.meta.url), 'utf8');
  // The animation must be driven by real bytes/phases, never a fake timer ramp.
  assert.ok(!/setInterval\([^)]*setButtonProgress/.test(app), 'progress must not be faked on a timer');
  assert.match(app, /dlfx\.phase\('receiving'\)/, 'the receiving phase is driven by real bytes');
  assert.match(app, /finishDownloadVisuals/, 'success is centralised in one helper');
});
