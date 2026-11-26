#!/usr/bin/env node
/**
 * Static-site validator for docs/ (runs in CI and locally: `node scripts/check-site.mjs`).
 *
 * GitHub Pages serves this project from a sub-path (`/Azyron-Website/`), so a
 * single root-absolute reference (`/assets/…`) silently breaks the whole site.
 * This script fails the build if that ever happens, and otherwise proves that
 * every asset, anchor and ARIA reference in the published HTML resolves.
 *
 * Exit code 0 = publishable, 1 = broken.
 */

import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = join(ROOT, 'docs');
const errors = [];
const warnings = [];
const checks = [];

const ok = (msg) => checks.push(`  ok   ${msg}`);
const fail = (msg) => errors.push(msg);

/* ------------------------------------------------------------------ helpers */
const read = (p) => readFileSync(p, 'utf8');

const attrPattern = /(?:href|src)\s*=\s*"([^"]+)"/g;

function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else out.push(relative(base, full));
  }
  return out;
}

/* ----------------------------------------------------- 1. required files exist */
const required = ['index.html', '404.html', '.nojekyll', 'favicon.svg', 'site.webmanifest', 'robots.txt',
  'assets/css/styles.css', 'assets/js/app.js', 'assets/js/github-data.js'];
for (const file of required) {
  if (!existsSync(join(SITE, file))) fail(`missing required file: docs/${file}`);
}
if (!errors.length) ok(`required files present (${required.length})`);

/* ------------------------------------------------- 2. no root-absolute paths */
const htmlFiles = ['index.html', '404.html'];
for (const file of htmlFiles) {
  const full = join(SITE, file);
  if (!existsSync(full)) continue;
  const html = read(full);

  for (const match of html.matchAll(attrPattern)) {
    const value = match[1];
    if (value.startsWith('#') || value.startsWith('mailto:') || value.startsWith('tel:')) continue;
    if (/^(https?:)?\/\//i.test(value) || value.startsWith('data:')) continue;
    if (value.startsWith('/')) {
      fail(`docs/${file}: root-absolute reference "${value}" breaks under /Azyron-Website/ — use "./…"`);
    }
  }
}
if (!errors.length) ok('all local references are relative (sub-path safe)');

/* ------------------------------- 3. every referenced local asset really exists */
function resolveLocalRef(fromFile, ref) {
  const clean = ref.split('#')[0].split('?')[0];
  if (!clean) return null;
  return ref.startsWith('./') || !clean.startsWith('/')
    ? join(SITE, dirname(fromFile), clean)
    : join(SITE, clean.slice(1));
}

for (const file of htmlFiles) {
  const full = join(SITE, file);
  if (!existsSync(full)) continue;
  for (const match of read(full).matchAll(attrPattern)) {
    const value = match[1];
    if (!value || value.startsWith('#') || /^(https?:)?\/\//i.test(value) || value.startsWith('data:')) continue;
    const target = resolveLocalRef(file, value);
    if (!target) continue;
    if (!existsSync(target)) fail(`docs/${file}: reference "${value}" → file not found`);
  }
}
// CSS url() references (fonts live one directory up from the css file)
for (const cssFile of listFiles(SITE).filter((f) => f.endsWith('.css'))) {
  const css = read(join(SITE, cssFile));
  for (const match of css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
    const value = match[1];
    if (/^(https?:)?\/\//i.test(value) || value.startsWith('data:') || value.startsWith('#')) continue;
    // url(#filter) / url(%23filter) inside an inline SVG data URI are fragments, not files
    if (/^%23|^#/.test(value)) continue;
    if (value.startsWith('/')) {
      fail(`docs/${cssFile}: root-absolute url(${value})`);
      continue;
    }
    const target = join(SITE, dirname(cssFile), value);
    if (!existsSync(target)) fail(`docs/${cssFile}: url(${value}) → file not found`);
  }
}
if (!errors.length) ok('every referenced asset exists on disk');

/* --------------------------------------- 4. JS module graph + syntax requires */
for (const file of htmlFiles) {
  const full = join(SITE, file);
  if (!existsSync(full)) continue;
  for (const match of read(full).matchAll(/<script[^>]+src="([^"]+)"/g)) {
    const value = match[1];
    if (value.startsWith('/')) fail(`docs/${file}: root-absolute script src "${value}"`);
    const target = resolveLocalRef(file, value);
    if (target && !existsSync(target)) fail(`docs/${file}: script "${value}" not found`);
  }
}
// relative imports inside the ESM files must resolve
for (const jsFile of listFiles(SITE).filter((f) => f.endsWith('.js'))) {
  const source = read(join(SITE, jsFile));
  for (const match of source.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
    const target = join(SITE, dirname(jsFile), match[1]);
    if (!existsSync(target)) fail(`docs/${jsFile}: imports "${match[1]}" which does not exist`);
  }
}
ok('browser module graph resolves');

/* ------------------------------- 5. HTML integrity: ids, anchors, ARIA targets */
const parserWarnings = [];
for (const file of htmlFiles) {
  const full = join(SITE, file);
  if (!existsSync(full)) continue;
  const html = read(full);

  // duplicate ids
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  const seen = new Set();
  for (const id of ids) {
    if (seen.has(id)) fail(`docs/${file}: duplicate id "${id}"`);
    seen.add(id);
  }

  // internal anchors must resolve
  for (const match of html.matchAll(/href="(#[^"]+)"/g)) {
    const target = match[1].slice(1);
    if (target && !seen.has(target)) fail(`docs/${file}: anchor "${match[1]}" has no matching id`);
  }

  // aria-controls / aria-labelledby must resolve
  for (const attr of ['aria-controls', 'aria-labelledby']) {
    for (const match of html.matchAll(new RegExp(`${attr}="([^"]+)"`, 'g'))) {
      for (const id of match[1].split(/\s+/)) {
        if (id && !seen.has(id)) fail(`docs/${file}: ${attr}="${id}" has no matching element`);
      }
    }
  }

  // external links must be safe
  for (const match of html.matchAll(/<a\b[^>]*target="_blank"[^>]*>/g)) {
    if (!/rel="[^"]*noopener/.test(match[0])) fail(`docs/${file}: target="_blank" without rel="noopener" → ${match[0].slice(0, 80)}`);
  }

  for (const match of html.matchAll(/<img\b[^>]*>/g)) {
    if (!/\salt=/.test(match[0])) parserWarnings.push(`docs/${file}: <img> without alt`);
  }
}
warnings.push(...parserWarnings);
if (!errors.length) ok('HTML ids, anchors and ARIA references resolve');

/* --------------------------------- 6. the [hidden] attribute must stay honest */
const css = listFiles(SITE).filter((f) => f.endsWith('.css')).map((f) => read(join(SITE, f))).join('\n');
const hiddenRuleIsGlobal = /\[hidden\]\s*\{[^}]*display:\s*none\s*!important/.test(css);
for (const file of htmlFiles) {
  const full = join(SITE, file);
  if (!existsSync(full)) continue;
  const html = read(full);
  const hiddenEls = [...html.matchAll(/<([a-z0-9-]+)[^>]*\shidden(?:[\s=>])[^>]*>/gi)];
  if (!hiddenEls.length) continue;
  if (!hiddenRuleIsGlobal) {
    fail(`docs/${file}: ${hiddenEls.length} element(s) use the hidden attribute but styles.css has no global [hidden]{display:none!important} rule — a display:flex/x rule can override it and leak the element`);
  }
}
if (!errors.length) ok('hidden attribute is enforced by CSS');

/* ------------------------------------ 7. section numbering must go 01..0N in order */
{
  const index = read(join(SITE, 'index.html'));
  const numbers = [...index.matchAll(/<span class="index">(\d+)<\/span>\s*([^<]*)/g)].map((m) => ({
    n: Number(m[1]),
    label: m[2].trim(),
  }));
  numbers.forEach((entry, i) => {
    if (entry.n !== i + 1) {
      fail(
        `docs/index.html: section "${entry.label}" is numbered ${String(entry.n).padStart(2, '0')} but is #${i + 1} on the page — inserting a section must renumber the rest`,
      );
    }
  });
  const live = numbers.findIndex((entry) => entry.label.startsWith('LIVE DOWNLOAD'));
  if (live !== 0) fail('docs/index.html: the LIVE DOWNLOAD STATISTICS section must come first, directly under the hero');
  if (!errors.length) ok(`section numbering 01..${String(numbers.length).padStart(2, '0')} in page order`);
}

/* --------------------------------- 7b. visitor counter is wired and honest */
{
  const index = read(join(SITE, 'index.html'));
  const js = read(join(SITE, 'assets/js/visitors.js'));

  for (const id of ['visitorUnique', 'visitorActive', 'visitorStatus', 'visitors']) {
    if (!index.includes(`id="${id}"`)) fail(`docs/index.html: visitor panel is missing #${id}`);
  }
  if (!/TOTAL UNIQUE VISITORS/.test(index)) fail('docs/index.html: must label the unique total "TOTAL UNIQUE VISITORS"');
  if (!/LIVE ACTIVE VISITORS/.test(index)) fail('docs/index.html: must label live activity separately as "LIVE ACTIVE VISITORS"');
  if (!/assets\/js\/visitors\.js/.test(index)) fail('docs/index.html: the visitor client is not loaded');

  // Never hardcode a visitor number in the markup or invent one in the script.
  if (/id="visitorUnique"[^>]*>\s*\d/.test(index)) fail('docs/index.html: the unique total must not be hardcoded');
  if (/id="visitorActive"[^>]*>\s*\d/.test(index)) fail('docs/index.html: the active total must not be hardcoded');
  if (/Math\.random\(\)\s*\*\s*\d/.test(js)) fail('docs/assets/js/visitors.js: visitor totals must never be simulated');
  if (/Math\.random\(\).*unique/i.test(js)) fail('docs/assets/js/visitors.js: visitor totals must never be simulated');

  // The API origin must not be invented: an empty meta is valid (and shows the
  // "not deployed" state), a guessed hostname is not.
  const meta = index.match(/<meta name="azyron:api" content="([^"]*)"/);
  if (!meta) fail('docs/index.html: missing <meta name="azyron:api"> so the API origin is configurable');
  else if (meta[1] && !/^https:\/\/[a-z0-9.-]+$/i.test(meta[1])) fail('docs/index.html: azyron:api must be empty or a bare https origin');

  if (!errors.length) ok('visitor panel present, labelled, configurable and never hardcoded');
}

/* ------------------- 7c. V2.1.0 is the release the site actually advertises */
{
  const index = read(join(SITE, 'index.html'));
  const data = read(join(SITE, 'assets/js/github-data.js'));

  // The site must not still be pointing at the superseded V1 release.
  for (const [label, text] of [
    ['docs/index.html', index],
    ['docs/assets/js/github-data.js', data],
  ]) {
    const stale = text.match(/azyronclient-v1\.0\.0|azyronclient-1\.0\.0|azyron-client-1\.0\.0/);
    if (stale) fail(`${label}: still references the V1 release (${stale[0]}) — V2.1.0 is the current release`);
  }

  if (!/azyronclient-v2\.1\.0/.test(data)) fail('docs/assets/js/github-data.js: must track azyronclient-v2.1.0');

  // The version badge and structured data must agree with the release.
  if (!/"softwareVersion":\s*"2\.1\.0"/.test(index)) fail('docs/index.html: softwareVersion must be 2.1.0');
  if (!/id="navVersion">v2\.1\.0</.test(index)) fail('docs/index.html: the version badge must read v2.1.0');

  // Every asset of the release must be reachable: the version list container and
  // the renderer that fills it must both exist.
  for (const id of ['liveGrid', 'mcList', 'mcAll', 'mcAllToggle']) {
    if (!index.includes(`id="${id}"`)) fail(`docs/index.html: missing #${id} (all release assets must be reachable)`);
  }
  const app = read(join(SITE, 'assets/js/app.js'));
  for (const fn of ['renderVersionList', 'paintVersionCounts', 'groupByMinecraft']) {
    if (!app.includes(fn)) fail(`docs/assets/js/app.js: ${fn} is missing — assets would not all be listed`);
  }
  if (!/data-mc-downloads/.test(app)) fail('docs/assets/js/app.js: per-file download counts are not rendered');

  if (!errors.length) ok('V2.1.0 is the advertised release and every asset is reachable');
}

/* --------------------------------------------------- 8. size budget (warning) */
const totalKb = listFiles(SITE)
  .filter((f) => !f.endsWith('.woff2'))
  .reduce((sum, f) => sum + statSync(join(SITE, f)).size, 0) / 1024;
if (totalKb > 900) warnings.push(`site payload is ${totalKb.toFixed(0)} KB (excluding fonts) — consider trimming`);
else ok(`payload ${totalKb.toFixed(0)} KB excluding fonts`);

/* ------------------------------------------------------------------- report */
console.log('AZYRON CLIENT — static site validation');
checks.forEach((line) => console.log(line));
if (warnings.length) {
  console.log('\nWarnings:');
  warnings.forEach((w) => console.log(`  warn ${w}`));
}
if (errors.length) {
  console.error(`\n${errors.length} error(s):`);
  errors.forEach((e) => console.error(`  FAIL ${e}`));
  process.exit(1);
}
console.log(`\nPASS — docs/ is publishable at /Azyron-Website/ (${htmlFiles.length} pages checked)`);
