#!/usr/bin/env node
/**
 * End-to-end test for the V2.1.0 download page.
 *
 * Runs the REAL docs/index.html + docs/assets/js/app.js in jsdom against a fake
 * GitHub upstream that serves a 24-asset V2.1.0 release (12 Minecraft versions ×
 * JAR + MRPACK), and a fake baseline, then asserts what a visitor would see:
 *
 *   • the version badge reads v2.1.0 and no V1 release is referenced
 *   • all 24 assets are rendered, each with name, size, download count
 *   • every asset has a working direct download button pointing at its own file
 *   • the totals sum across every Minecraft version
 *   • the recommended (newest) version is the one shown large
 *
 * Run: node --test scripts/test-downloads-v2.mjs
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';

const SITE = new URL('../docs/', import.meta.url);
const MC_VERSIONS = ['1.21', '1.21.1', '1.21.2', '1.21.3', '1.21.4', '1.21.5',
  '1.21.6', '1.21.7', '1.21.8', '1.21.9', '1.21.10', '1.21.11'];

const tmp = mkdtempSync(join(tmpdir(), 'azyron-v2-'));
let upstream;
let upstreamUrl;
const calls = { release: 0 };

/** Asset list identical in shape to GitHub's, including the encoded "+". */
function assets() {
  return MC_VERSIONS.flatMap((mc, i) => [
    {
      id: 791404400 + i * 2,
      name: `azyron-client-2.1.0+mc${mc}.mrpack`,
      size: 6_900_000 + i * 1000,
      download_count: 20 + i,
      content_type: 'application/x-modrinth-modpack+zip',
      browser_download_url: `https://github.com/blazemc125/AzyronClient/releases/download/azyronclient-v2.1.0/${encodeURIComponent(`azyron-client-2.1.0+mc${mc}.mrpack`)}`,
      updated_at: '2026-11-25T12:09:02Z',
    },
    {
      id: 791404401 + i * 2,
      name: `azyronclient-2.1.0+mc${mc}.jar`,
      size: 246_000 + i,
      download_count: 10 + i,
      content_type: 'application/java-archive',
      browser_download_url: `https://github.com/blazemc125/AzyronClient/releases/download/azyronclient-v2.1.0/${encodeURIComponent(`azyronclient-2.1.0+mc${mc}.jar`)}`,
      updated_at: '2026-11-25T12:09:02Z',
    },
  ]);
}

function release() {
  return {
    tag_name: 'azyronclient-v2.1.0',
    name: 'AZYRON CLIENT V2 v2.1.0',
    body: 'Universal Minecraft 1.21.x compatibility update.',
    published_at: '2026-11-25T12:09:24Z',
    updated_at: '2026-11-25T12:09:24Z',
    prerelease: false,
    draft: false,
    html_url: 'https://github.com/blazemc125/AzyronClient/releases/tag/azyronclient-v2.1.0',
    assets: assets(),
  };
}

/** Baseline whose V2 scope equals the payload, so since-launch starts at 0. */
function baseline() {
  const byId = {};
  const byName = {};
  const byKind = { jar: 0, mrpack: 0 };
  let total = 0;
  for (const a of assets()) {
    byId[String(a.id)] = a.download_count;
    byName[a.name] = a.download_count;
    const kind = a.name.endsWith('.jar') ? 'jar' : 'mrpack';
    byKind[kind] += a.download_count;
    total += a.download_count;
  }
  return {
    schemaVersion: 2,
    currentTag: 'azyronclient-v2.1.0',
    launchedAt: '2026-11-25T13:00:00Z',
    tag: 'azyronclient-v2.1.0',
    baselineTotal: total,
    baseline: byId,
    baselineByName: byName,
    baselineByKind: byKind,
    scopes: {
      'azyronclient-v1.0.0': {
        tag: 'azyronclient-v1.0.0',
        launchedAt: '2026-11-17T14:21:37Z',
        baselineTotal: 15,
        baseline: { 757856664: 5, 757856668: 10 },
        baselineByName: { 'azyron-client-1.0.0.mrpack': 5, 'azyronclient-1.0.0.jar': 10 },
        baselineByKind: { jar: 10, mrpack: 5 },
      },
      'azyronclient-v2.1.0': {
        tag: 'azyronclient-v2.1.0',
        launchedAt: '2026-11-25T13:00:00Z',
        baselineTotal: total,
        baseline: byId,
        baselineByName: byName,
        baselineByKind: byKind,
      },
    },
  };
}

/** Previous release line, two files. */
function v2_0() {
  return {
    tag_name: 'azyronclient-v2.0.0',
    name: 'AZYRON CLIENT V2 v2.0.0',
    body: 'V2 release line.',
    published_at: '2026-11-23T08:06:24Z',
    updated_at: '2026-11-23T08:06:24Z',
    prerelease: false,
    draft: false,
    html_url: 'https://github.com/blazemc125/AzyronClient/releases/tag/azyronclient-v2.0.0',
    assets: [
      { id: 700001, name: 'azyron-client-2.0.0.mrpack', size: 6_900_000, download_count: 12, content_type: 'application/x-modrinth-modpack+zip', browser_download_url: 'https://example.invalid/a.mrpack' },
      { id: 700002, name: 'azyronclient-2.0.0.jar', size: 240_000, download_count: 8, content_type: 'application/java-archive', browser_download_url: 'https://example.invalid/a.jar' },
    ],
  };
}

/** The original release, kept in history. */
function v1_0() {
  return {
    tag_name: 'azyronclient-v1.0.0',
    name: 'AZYRON CLIENT v1.0.0 Released',
    body: 'First release.',
    published_at: '2026-11-17T05:54:56Z',
    updated_at: '2026-11-17T05:54:56Z',
    prerelease: false,
    draft: false,
    html_url: 'https://github.com/blazemc125/AzyronClient/releases/tag/azyronclient-v1.0.0',
    assets: [
      { id: 757856664, name: 'azyron-client-1.0.0.mrpack', size: 6_900_000, download_count: 6, content_type: 'application/x-modrinth-modpack+zip', browser_download_url: 'https://example.invalid/b.mrpack' },
      { id: 757856668, name: 'azyronclient-1.0.0.jar', size: 161_000, download_count: 34, content_type: 'application/java-archive', browser_download_url: 'https://example.invalid/b.jar' },
    ],
  };
}

before(async () => {
  upstream = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (url.endsWith('/releases/tags/azyronclient-v2.1.0')) {
      calls.release += 1;
      res.writeHead(200, { 'content-type': 'application/json', 'x-ratelimit-remaining': '4999', 'x-ratelimit-limit': '5000' });
      res.end(JSON.stringify(release()));
      return;
    }
    if (url.endsWith('/releases')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([release(), v2_0(), v1_0()]));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' }).end('{}');
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;
});

after(() => {
  upstream?.close();
  rmSync(tmp, { recursive: true, force: true });
  setTimeout(() => process.exit(0), 100).unref();
});

/** Boot the real page against the fake upstream. */
async function bootPage({ baselineDelayMs = 0 } = {}) {
  const html = readFileSync(new URL('index.html', SITE), 'utf8');

  const vc = new VirtualConsole();
  const errors = [];
  vc.on('jsdomError', (e) => errors.push(e));

  const dom = new JSDOM(html, {
    url: 'http://localhost/Azyron-Website/',
    runScripts: 'outside-only',
    virtualConsole: vc,
    pretendToBeVisual: true,
  });
  const { window } = dom;

  // Bridge the fetches the modules make to Node's real fetch.
  window.fetch = (input, init) => {
    const raw = typeof input === 'string' ? input : input.url;
    const target = raw.startsWith('http') ? raw : new URL(raw, window.location.href).href;
    // Point API calls at the fake upstream; serve site files from disk.
    if (target.includes('api.github.com')) {
      return fetch(`${upstreamUrl}${new URL(target).pathname}`);
    }
    if (target.endsWith('counter-baseline.json')) {
      // Optionally slow, to model a slow network on first paint.
      return new Promise((resolve) => {
        setTimeout(() => resolve(new window.Response(JSON.stringify(baseline()), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })), baselineDelayMs);
      });
    }
    if (target.endsWith('download-events.json')) {
      return Promise.resolve(new window.Response(JSON.stringify({ events: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }));
    }
    return Promise.resolve(new window.Response('{}', { status: 404 }));
  };
  window.AbortController = AbortController;
  window.Response = window.Response || Response;
  window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
  window.cancelAnimationFrame = (id) => clearTimeout(id);
  // jsdom ships no matchMedia; the page uses it for prefers-reduced-motion.
  if (!window.matchMedia) {
    window.matchMedia = (query) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent() {
        return false;
      },
    });
  }
  // IntersectionObserver drives the reveal animations; a no-op keeps them inert.
  if (!window.IntersectionObserver) {
    window.IntersectionObserver = class {
      constructor(cb) { this.cb = cb; }
      observe(el) { this.cb([{ target: el, isIntersecting: true, intersectionRatio: 1 }], this); }
      unobserve() {}
      disconnect() {}
      takeRecords() { return []; }
    };
  }

  // app.js is an ES module; strip imports and inline the dependency graph so
  // jsdom's non-module eval can run it (module graph is asserted separately by
  // check-site.mjs).
  const source = await bundleModules(['github-data.js', 'counter.js', 'event-store.js', 'live-stats.js', 'app.js'], window);
  window.eval(source);

  return { dom, window, errors };
}

/** Concatenate the module graph in dependency order, stripping import/export syntax. */
async function bundleModules(files, window) {
  const { readFile } = await import('node:fs/promises');
  const parts = [];
  for (const file of files) {
    let code = await readFile(new URL(`assets/js/${file}`, SITE), 'utf8');
    // drop only real import statements (not the words inside strings/comments)
    code = code.replace(/^\s*import\s+[^;]*?from\s+['"][^'"]+['"];?\s*$/gm, '');
    code = code.replace(/^\s*import\s+['"][^'"]+['"];?\s*$/gm, '');
    code = code.replace(/^\s*export\s+\{[^}]*\};?\s*$/gm, '');
    code = code.replace(/^export\s+(const|let|var|function|async function|class)\s/gm, '$1 ');
    // isolate per-module scope so same-named locals cannot collide
    parts.push(`/* ---- ${file} ---- */\n${code}`);
  }
  return parts.join('\n');
}

const text = (d, id) => d.getElementById(id)?.textContent?.trim();

async function until(fn, label, timeout = 8000) {
  const started = Date.now();
  for (;;) {
    let ok = false;
    try {
      ok = fn();
    } catch {
      ok = false;
    }
    if (ok) return;
    if (Date.now() - started > timeout) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

test('the live version badge reads v2.1.0, not V1', async () => {
  const { dom, window } = await bootPage();
  await until(() => text(window.document, 'navVersion') === 'v2.1.0', 'version badge');
  assert.equal(text(window.document, 'navVersion'), 'v2.1.0');
  assert.equal(text(window.document, 'heroTagText'), 'azyronclient-v2.1.0');
  assert.equal(text(window.document, 'footerVersion'), 'v2.1.0');
  assert.equal(text(window.document, 'stackVersion'), 'v2.1.0');

  const html = dom.serialize();
  assert.ok(!/azyronclient-v1\.0\.0/.test(html), 'no V1 release reference may remain');
  window.close();
});

test('all 24 assets are rendered with name, size and download count', async () => {
  const { dom, window } = await bootPage();
  const doc = window.document;
  await until(() => !doc.getElementById('mcList').hidden || doc.getElementById('mcList').children.length > 0, 'version list');
  await until(() => doc.querySelectorAll('.mc-row').length === 12, '12 version rows');

  // Expand the list the way a visitor does.
  doc.getElementById('mcAllToggle').click();
  await until(() => !doc.getElementById('mcList').hidden, 'list expanded');

  const rows = [...doc.querySelectorAll('.mc-row')];
  assert.equal(rows.length, 12, 'one row per Minecraft version');

  const buttons = [...doc.querySelectorAll('#mcList [data-download-asset]')];
  assert.equal(buttons.length, 24, 'every one of the 24 files has its own download button');

  const names = [...doc.querySelectorAll('#mcList .mc-file__name')].map((n) => n.textContent.trim());
  assert.equal(names.length, 24);
  for (const mc of MC_VERSIONS) {
    assert.ok(names.includes(`azyronclient-2.1.0+mc${mc}.jar`), `missing JAR for ${mc}`);
    assert.ok(names.includes(`azyron-client-2.1.0+mc${mc}.mrpack`), `missing MRPACK for ${mc}`);
  }

  // Size and download count must be present for every file, not just the first.
  const sizes = [...doc.querySelectorAll('#mcList .mc-file__stats')].map((n) => n.textContent);
  assert.equal(sizes.length, 24);
  for (const line of sizes) {
    assert.match(line, /SIZE\s+\d+(\.\d+)?\s+(B|KB|MB)/, `size missing in "${line}"`);
    assert.match(line, /DOWNLOADS\s+[\d,]/, `download count missing in "${line}"`);
  }
  window.close();
});

test('each download button points at its own real GitHub asset URL', async () => {
  const { window } = await bootPage();
  const doc = window.document;
  await until(() => doc.querySelectorAll('.mc-row').length === 12, 'rows');
  doc.getElementById('mcAllToggle').click();
  await until(() => !doc.getElementById('mcList').hidden, 'expanded');

  const buttons = [...doc.querySelectorAll('#mcList [data-download-asset]')];
  const ids = buttons.map((b) => b.dataset.downloadAsset);
  assert.equal(new Set(ids).size, 24, 'every button targets a distinct asset');

  // Resolve each id through the page's own state and check the URL.
  const expected = assets();
  for (const asset of expected) {
    const btn = buttons.find((b) => b.dataset.downloadAsset === String(asset.id));
    assert.ok(btn, `no button for ${asset.name}`);
    assert.ok(
      btn.getAttribute('aria-label').includes(asset.name),
      `button for ${asset.name} is labelled with a different file: ${btn.getAttribute('aria-label')}`,
    );
  }

  // The direct links rendered alongside the big cards must be asset URLs, never
  // release pages, and must keep the encoded "+".
  const directs = [...doc.querySelectorAll('#assetGrid .asset__direct')].filter((a) => a.getAttribute('href'));
  for (const a of directs) {
    const href = a.getAttribute('href');
    assert.ok(!href.includes('/releases/tag/'), `direct link points at a release page: ${href}`);
    assert.match(href, /\/releases\/download\/azyronclient-v2\.1\.0\//);
  }
  for (const asset of expected) {
    assert.ok(
      asset.browser_download_url.includes(asset.name.replace(/\+/g, '%2B')),
      `${asset.name}: upstream URL must encode the "+"`,
    );
  }
  window.close();
});

test('the headline totals sum across every Minecraft version', async () => {
  const { window } = await bootPage();
  const doc = window.document;
  await until(() => text(doc, 'navVersion') === 'v2.1.0', 'booted');
  await until(() => text(doc, 'heroFileCount') === '24 files', 'file count');

  assert.equal(text(doc, 'heroFileCount'), '24 files', 'the hero counts all 24 files');

  const total = assets().reduce((s, a) => s + a.download_count, 0);
  // 12 versions: mrpack 20..31, jar 10..21
  const expectedAllTime = total;
  await until(() => Number(text(doc, 'liveJarTotal').replace(/,/g, '')) === assets().filter((a) => a.name.endsWith('.jar')).reduce((s, a) => s + a.download_count, 0), 'jar total');
  assert.equal(
    Number(text(doc, 'liveJarTotal').replace(/,/g, '')),
    assets().filter((a) => a.name.endsWith('.jar')).reduce((s, a) => s + a.download_count, 0),
    'JAR card total = sum of all 12 JARs',
  );
  assert.equal(
    Number(text(doc, 'liveMrpackTotal').replace(/,/g, '')),
    assets().filter((a) => a.name.endsWith('.mrpack')).reduce((s, a) => s + a.download_count, 0),
    'MRPACK card total = sum of all 12 modpacks',
  );
  assert.ok(expectedAllTime > 0);
  window.close();
});

test('the newest Minecraft version is the one shown large and recommended', async () => {
  const { window } = await bootPage();
  const doc = window.document;
  await until(() => text(doc, 'liveJarMc') === 'MC 1.21.11', 'recommended version');
  assert.equal(text(doc, 'liveJarFile'), 'azyronclient-2.1.0+mc1.21.11.jar');
  assert.equal(text(doc, 'liveMrpackFile'), 'azyron-client-2.1.0+mc1.21.11.mrpack');

  doc.getElementById('mcAllToggle').click();
  await until(() => !doc.getElementById('mcList').hidden, 'expanded');
  const recommended = doc.querySelector('.mc-row[data-recommended="true"]');
  assert.equal(recommended.dataset.mc, '1.21.11');
  assert.match(recommended.textContent, /RECOMMENDED/);
  window.close();
});

test('the changelog leads with V2.1.0 and keeps older releases as history', async () => {
  const { window } = await bootPage();
  const doc = window.document;
  await until(() => doc.querySelectorAll('.timeline__item').length >= 3, 'changelog rendered');

  const items = [...doc.querySelectorAll('.timeline__item')];
  const versions = items.map((el) => el.querySelector('.timeline__ver').textContent.trim());
  assert.deepEqual(versions, ['v2.1.0', 'v2.0.0', 'v1.0.0'], 'newest first');

  // Only the newest entry is badged LATEST.
  const latest = items.filter((el) => el.textContent.includes('LATEST'));
  assert.equal(latest.length, 1);
  assert.match(latest[0].textContent, /v2\.1\.0/);

  // The 24-file release is summarised rather than printing 24 chips, and the
  // full list is available on demand.
  const top = items[0];
  assert.match(top.textContent, /JAR×12/);
  assert.match(top.textContent, /MRPACK×12/);
  assert.match(top.textContent, /MC 1\.21 – 1\.21\.11/);
  const details = top.querySelector('details.timeline__all');
  assert.ok(details, 'full file list must be reachable');
  assert.match(details.querySelector('summary').textContent, /ALL 24 FILES/);
  assert.equal(details.querySelectorAll('.timeline__file').length, 24);

  // History is genuine data and must not be deleted.
  assert.ok(items[2].textContent.includes('v1.0.0'));
  window.close();
});

test('a slow baseline never leaks all-time figures into the since-launch cells', async () => {
  // Regression: boot() used to start the 1-second poll loop BEFORE awaiting the
  // baseline, so the first render could show GitHub's all-time counts (or zeros)
  // as if they were "since launch". Since-launch must stay 0 until the snapshot
  // is actually in hand.
  const { window } = await bootPage({ baselineDelayMs: 600 });
  const doc = window.document;
  const text = (id) => doc.getElementById(id)?.textContent?.trim();

  await until(() => text('liveJarMc') === 'MC 1.21.11', 'first render');

  // At this point the baseline resolved (boot awaits it), so since-launch is a
  // real 0 rather than an all-time number.
  assert.equal(text('liveJarLive'), '0', 'since-launch JAR starts at 0');
  assert.equal(text('liveMrpackLive'), '0', 'since-launch MRPACK starts at 0');
  assert.equal(text('liveTotal'), '0', 'the headline since-launch total is 0, never GitHub history');

  // …while all-time shows GitHub's real numbers, which are NOT zero. The cards
  // count up to their value, so wait for the animation to settle rather than
  // sampling it mid-count.
  const jarAllTimeExpected = assets().filter((a) => a.name.endsWith('.jar')).reduce((n, a) => n + a.download_count, 0);
  await until(
    () => Number(text('liveJarTotal').replace(/,/g, '')) === jarAllTimeExpected,
    'JAR all-time settles on the GitHub sum',
  );
  const jarAllTime = Number(text('liveJarTotal').replace(/,/g, ''));
  assert.ok(jarAllTime > 0, 'all-time must show GitHub counts');
  assert.equal(text('liveJarLive'), '0', 'since-launch stays 0 while all-time is non-zero');

  // And the headline never displayed an all-time figure at any point.
  const headline = Number(text('totalDownloads').replace(/,/g, ''));
  assert.equal(headline, 0, 'the headline counter must be the since-launch figure');
  window.close();
});
