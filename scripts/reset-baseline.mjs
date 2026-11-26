#!/usr/bin/env node
/* =============================================================================
   Build the "Downloads Since Launch" baseline.

   The site shows (live GitHub download_count − baseline), so a baseline is a
   snapshot of GitHub's counters at the moment counting should start from zero.

   TWO SCOPES, ON PURPOSE
   ----------------------
   The current release (V2.1.0, 24 files) is the headline counter and starts at
   zero from its launch. The earlier releases keep their own historical baseline
   so their real downloads are never deleted or re-zeroed — they simply stop
   being the headline. `scopes` in the output file holds one entry per release
   line, and the site picks the scope that matches the live release tag.

     scopes[<tag>] = { launchedAt, baseline, baselineByName, baselineByKind, … }

   The V2.1.0 scope is written once (the first time this script sees that tag)
   and is never moved again unless you explicitly ask for it — re-running the
   script on the same tag preserves the original `launchedAt`, because moving a
   baseline forward would silently reset a number the site already published.

   Usage:
     node scripts/reset-baseline.mjs                       # snapshot current tag
     node scripts/reset-baseline.mjs --tag azyronclient-v2.1.0
     node scripts/reset-baseline.mjs --dry-run             # show, write nothing
     node scripts/reset-baseline.mjs --force-scope         # deliberately re-zero
     GITHUB_TOKEN=… node scripts/reset-baseline.mjs        # avoids rate limits

   This does NOT and CANNOT change GitHub's own all-time download counters — those
   live on GitHub's servers and are the real record. It only moves the point from
   which this website counts.
   ============================================================================= */

import { writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const OWNER = 'blazemc125';
const REPO = 'AzyronClient';
const OUT = new URL('../docs/data/counter-baseline.json', import.meta.url);

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const TAG = option('--tag', 'azyronclient-v2.1.0');
const dryRun = flag('--dry-run');
const forceScope = flag('--force-scope');

const kindOf = (name = '') => {
  const lower = String(name).toLowerCase();
  if (lower.endsWith('.jar')) return 'jar';
  if (lower.endsWith('.mrpack')) return 'mrpack';
  if (lower.endsWith('.zip')) return 'zip';
  return 'file';
};

/** The Minecraft version an asset targets, parsed from its file name. */
const minecraftOf = (name = '') => {
  const match = /mc(\d+\.\d+(?:\.\d+)?)/i.exec(String(name));
  return match ? match[1] : null;
};

const url = `https://api.github.com/repos/${OWNER}/${REPO}/releases/tags/${encodeURIComponent(TAG)}`;
const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'AzyronClientWebsite/1.0' };
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

const response = await fetch(url, { headers });

if (!response.ok) {
  console.error(`✗ GitHub API responded ${response.status} — baseline NOT changed.`);
  if (response.status === 403) console.error('  (rate limited; retry shortly or set GITHUB_TOKEN)');
  process.exit(1);
}

const release = await response.json();
const assets = release.assets || [];

if (!assets.length) {
  console.error('✗ The release has no assets — refusing to write an empty baseline.');
  process.exit(1);
}

/** Snapshot one release's counters into a scope record. */
function buildScope(tag, releaseAssets, launchedAt) {
  const baseline = {};
  const baselineByName = {};
  const baselineByKind = {};
  const baselineByMinecraft = {};
  let baselineTotal = 0;

  for (const asset of releaseAssets) {
    const count = Number(asset.download_count) || 0;
    baseline[String(asset.id)] = count;
    baselineByName[asset.name] = count;
    const kind = kindOf(asset.name);
    baselineByKind[kind] = (baselineByKind[kind] || 0) + count;
    baselineTotal += count;
  }

  return { tag, launchedAt, baselineTotal, baseline, baselineByName, baselineByKind, baselineByMinecraft };
}

const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

const previous = existsSync(OUT) ? JSON.parse(await readFile(OUT, 'utf8')) : null;
const previousScopes = previous?.scopes || {};

// Refuse to move any scope backwards: that would resurrect downloads the site has
// already counted and reported, and the published number would jump for no reason.
if (previousScopes[TAG] && !forceScope) {
  const before = previousScopes[TAG];
  const regressions = [];
  for (const asset of assets) {
    const was = Number(before.baseline?.[String(asset.id)]);
    if (Number.isFinite(was) && asset.download_count < was) {
      regressions.push(`${asset.name}: baseline ${was} → live ${asset.download_count}`);
    }
  }
  if (regressions.length) {
    console.error(`✗ GitHub reports FEWER downloads than the stored ${TAG} baseline:`);
    regressions.forEach((line) => console.error(`   ${line}`));
    console.error('  Writing this would make the site count downloads that already happened.');
    console.error('  Pass --force-scope only if you are certain (e.g. an asset was re-uploaded).');
    process.exit(1);
  }

  console.log(`✓ ${TAG} already has a baseline (launched ${before.launchedAt}) — keeping it.`);
  console.log('  Re-zeroing is a deliberate act: pass --force-scope if that is really what you want.');
  process.exit(0);
}

// Start every other known scope from the stored value: history is preserved.
const scopes = { ...previousScopes };

// The legacy top-level fields are kept in sync with the CURRENT scope so older
// readers keep working, while `scopes` carries the per-release history.
const currentScope = buildScope(release.tag_name || TAG, assets, now);
const legacyV1 = previousScopes['azyronclient-v1.0.0'] || (previous && !previous.scopes ? previous : null);

if (!scopes['azyronclient-v1.0.0'] && legacyV1) {
  // Preserve the original single-scope file as the V1 scope, exactly as it was.
  scopes['azyronclient-v1.0.0'] = {
    tag: legacyV1.tag || 'azyronclient-v1.0.0',
    launchedAt: legacyV1.launchedAt || null,
    baselineTotal: legacyV1.baselineTotal ?? 0,
    baseline: legacyV1.baseline || {},
    baselineByName: legacyV1.baselineByName || {},
    baselineByKind: legacyV1.baselineByKind || {},
    baselineByMinecraft: legacyV1.baselineByMinecraft || {},
  };
}

scopes[currentScope.tag] = currentScope;

const payload = {
  schemaVersion: 2,
  description:
    "AZYRON CLIENT download baseline. The site shows 'Downloads Since V2 Launch' as (live GitHub download_count - baseline) for the current release, so that counter starts at exactly 0 and every increment is a real download GitHub recorded after this point. Earlier releases keep their own scope under `scopes` so their history is never deleted or re-zeroed. Generated by scripts/reset-baseline.mjs — never edit these numbers by hand.",
  currentTag: currentScope.tag,
  launchedAt: currentScope.launchedAt,
  repo: `${OWNER}/${REPO}`,
  tag: currentScope.tag,
  baselineTotal: currentScope.baselineTotal,
  baseline: currentScope.baseline,
  baselineByName: currentScope.baselineByName,
  baselineByKind: currentScope.baselineByKind,
  scopes,
};

const json = `${JSON.stringify(payload, null, 2)}\n`;

console.log(`GitHub release ${currentScope.tag}  (${assets.length} assets)`);
for (const asset of assets) {
  console.log(
    `  ${asset.name.padEnd(40)} all-time ${String(asset.download_count).padStart(5)}  mc ${minecraftOf(asset.name) || '—'}`,
  );
}
console.log(`  ${'TOTAL'.padEnd(40)} all-time ${String(currentScope.baselineTotal).padStart(5)}  → since launch reads 0`);
console.log(`\nlaunchedAt: ${now}`);
console.log(`scopes kept: ${Object.keys(scopes).join(', ')}`);

if (dryRun) {
  console.log('\n--dry-run: nothing written.');
  process.exit(0);
}

await writeFile(OUT, json);
console.log('\n✓ wrote docs/data/counter-baseline.json — the site now counts V2.1.0 from 0.');
