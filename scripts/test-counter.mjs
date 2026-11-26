#!/usr/bin/env node
/**
 * Unit tests for the "Downloads Since Launch" counter (docs/assets/js/counter.js).
 *
 * These run in CI and locally (`node --test scripts/`). They prove the
 * properties that matter:
 *   1. the counter STARTS AT ZERO — GitHub's historical counts never leak in;
 *   2. it only ever increments by a REAL difference in GitHub's own counters,
 *      tracked separately for JAR and MRPACK, and can never go negative;
 *   3. each release line has its OWN baseline scope, so moving the headline to
 *      V2.1.0 does not delete or re-zero the historical V1 record;
 *   4. a release with many assets (V2.1.0 ships 24) totals correctly across
 *      every Minecraft version instead of picking one file.
 */

import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  computeSinceLaunch,
  parseBaseline,
  scopeFor,
  summariseKinds,
  BASELINE_URL,
} from '../docs/assets/js/counter.js';

const BASELINE_RAW = JSON.parse(readFileSync(new URL('../docs/data/counter-baseline.json', import.meta.url), 'utf8'));
const BASELINE = parseBaseline(BASELINE_RAW);

// Nothing here hard-codes the shipped numbers: the snapshot is read and the
// expectations are derived from it, so a re-baseline can never desync the suite.
const V1_TAG = 'azyronclient-v1.0.0';
const V1_SCOPE = BASELINE_RAW.scopes[V1_TAG];
const V1_JAR_ID = '757856668';
const V1_MRPACK_ID = '757856664';
const V1_JAR = V1_SCOPE.baseline[V1_JAR_ID];
const V1_MRPACK = V1_SCOPE.baseline[V1_MRPACK_ID];

const releaseWith = (tag, jar, mrpack) => ({
  tag,
  assets: [
    { id: 757856664, name: 'azyron-client-1.0.0.mrpack', downloads: mrpack },
    { id: 757856668, name: 'azyronclient-1.0.0.jar', downloads: jar },
  ],
});
const v1Release = (jar, mrpack) => releaseWith(V1_TAG, jar, mrpack);

/** A V2.1.0-shaped release: one JAR + one .mrpack per Minecraft version. */
const v2Release = (versions, counts = {}) => ({
  tag: 'azyronclient-v2.1.0',
  assets: versions.flatMap((mc) => [
    {
      id: Number(`1${mc.replace(/\./g, '')}`),
      name: `azyronclient-2.1.0+mc${mc}.jar`,
      downloads: counts[`jar@${mc}`] ?? 0,
    },
    {
      id: Number(`2${mc.replace(/\./g, '')}`),
      name: `azyron-client-2.1.0+mc${mc}.mrpack`,
      downloads: counts[`mrpack@${mc}`] ?? 0,
    },
  ]),
});

const V2_VERSIONS = ['1.21', '1.21.1', '1.21.2', '1.21.3', '1.21.4', '1.21.5',
  '1.21.6', '1.21.7', '1.21.8', '1.21.9', '1.21.10', '1.21.11'];

/* ------------------------------------------------------- the baseline file */

test('the baseline file carries one scope per release line', () => {
  assert.ok(BASELINE, 'baseline should parse');
  assert.equal(BASELINE.schemaVersion, 2);
  assert.equal(BASELINE.currentTag, 'azyronclient-v2.1.0', 'V2.1.0 is the current release');
  assert.deepEqual(Object.keys(BASELINE.scopes).sort(), [V1_TAG, 'azyronclient-v2.1.0'].sort());
  assert.equal(BASELINE.scopes['azyronclient-v2.1.0'].baselineTotal, BASELINE_RAW.baselineTotal);
});

test('the V1 historical baseline is preserved exactly, not deleted', () => {
  assert.ok(V1_SCOPE, 'the V1 scope must still exist after moving to V2');
  assert.equal(V1_SCOPE.launchedAt, '2026-11-17T14:21:37Z', 'the original V1 launch time is unchanged');
  assert.equal(V1_SCOPE.baseline[V1_JAR_ID], V1_JAR);
  assert.equal(V1_SCOPE.baseline[V1_MRPACK_ID], V1_MRPACK);
  assert.equal(V1_SCOPE.baselineTotal, V1_JAR + V1_MRPACK);
});

test('the V2.1.0 scope covers all 24 assets of the release', () => {
  const v2 = BASELINE.scopes['azyronclient-v2.1.0'];
  const ids = Object.keys(v2.baseline);
  assert.equal(ids.length, 24, '12 Minecraft versions × JAR + MRPACK');
  assert.equal(v2.baselineByKind.jar + v2.baselineByKind.mrpack, v2.baselineTotal);
  assert.match(v2.launchedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
});

/* ------------------------------------------------------- starting at zero */

test('the V2.1.0 headline is ZERO at launch, not GitHub history', () => {
  const counts = {};
  for (const mc of V2_VERSIONS) {
    // exactly the baseline values → a perfect zero reading
    counts[`jar@${mc}`] = BASELINE.scopes['azyronclient-v2.1.0'].baselineByName[`azyronclient-2.1.0+mc${mc}.jar`];
    counts[`mrpack@${mc}`] = BASELINE.scopes['azyronclient-v2.1.0'].baselineByName[`azyron-client-2.1.0+mc${mc}.mrpack`];
  }
  const result = computeSinceLaunch(v2Release(V2_VERSIONS, counts), BASELINE);
  assert.equal(result.total, 0, 'must start from zero');
  assert.equal(result.byKind.jar, 0);
  assert.equal(result.byKind.mrpack, 0);
  assert.equal(result.hasScope, true);
  assert.equal(result.liveTotal, BASELINE.scopes['azyronclient-v2.1.0'].baselineTotal);
});

test('a V2 download on any single Minecraft version increments the total', () => {
  const jarBase = BASELINE.scopes['azyronclient-v2.1.0'].baselineByName['azyronclient-2.1.0+mc1.21.11.jar'];
  const packBase = BASELINE.scopes['azyronclient-v2.1.0'].baselineByName['azyron-client-2.1.0+mc1.21.11.mrpack'];
  const result = computeSinceLaunch(
    v2Release(V2_VERSIONS, { 'jar@1.21.11': jarBase + 1, 'mrpack@1.21.11': packBase + 2 }),
    BASELINE,
  );
  assert.equal(result.total, 3);
  assert.equal(result.byKind.jar, 1);
  assert.equal(result.byKind.mrpack, 2);
});

test('downloads across MANY Minecraft versions all sum into the total', () => {
  const scope = BASELINE.scopes['azyronclient-v2.1.0'];
  const counts = {};
  // +1 on every single one of the 24 files
  for (const mc of V2_VERSIONS) {
    counts[`jar@${mc}`] = scope.baselineByName[`azyronclient-2.1.0+mc${mc}.jar`] + 1;
    counts[`mrpack@${mc}`] = scope.baselineByName[`azyron-client-2.1.0+mc${mc}.mrpack`] + 1;
  }
  const result = computeSinceLaunch(v2Release(V2_VERSIONS, counts), BASELINE);
  assert.equal(result.total, 24, 'every asset contributes, not just the first of each kind');
  assert.equal(result.byKind.jar, 12);
  assert.equal(result.byKind.mrpack, 12);
  assert.equal(result.perAsset.length, 24);
});

/* ---------------------------------------------------------- scope isolation */

test('switching release scopes never mixes V1 and V2 numbers', () => {
  // The V1 scope still reports its own downloads when the V1 release is shown.
  const v1 = computeSinceLaunch(v1Release(V1_JAR + 4, V1_MRPACK), BASELINE);
  assert.equal(v1.scopeTag, V1_TAG);
  assert.equal(v1.total, 4);

  // …and the V2 scope is untouched by that.
  const v2 = computeSinceLaunch(v2Release(V2_VERSIONS), BASELINE);
  assert.equal(v2.scopeTag, 'azyronclient-v2.1.0');
  assert.equal(v2.total, 0);
});

test('an unknown release tag counts from zero instead of inheriting a baseline', () => {
  const result = computeSinceLaunch(
    { tag: 'azyronclient-v9.9.9', assets: [{ id: 1, name: 'azyronclient-9.9.9.jar', downloads: 7 }] },
    BASELINE,
  );
  assert.equal(result.total, 7, 'a brand-new release line starts fresh, not against V1 history');
  assert.equal(result.hasScope, false);
});

test('scopeFor falls back to the current scope only when no tag is given', () => {
  assert.equal(scopeFor(BASELINE, V1_TAG).tag, V1_TAG);
  assert.equal(scopeFor(BASELINE, 'azyronclient-v2.1.0').tag, 'azyronclient-v2.1.0');
  assert.equal(scopeFor(BASELINE, null).tag, 'azyronclient-v2.1.0');
  assert.equal(scopeFor(null, V1_TAG), null);
});

/* --------------------------------------------------------------- integrity */

test('JAR and MRPACK counters stay independent', () => {
  const scope = BASELINE.scopes['azyronclient-v2.1.0'];
  const jarOnly = computeSinceLaunch(
    v2Release(V2_VERSIONS, { 'jar@1.21.1': scope.baselineByName['azyronclient-2.1.0+mc1.21.1.jar'] + 2 }),
    BASELINE,
  );
  assert.equal(jarOnly.byKind.jar, 2);
  assert.equal(jarOnly.byKind.mrpack, 0);

  const packOnly = computeSinceLaunch(
    v2Release(V2_VERSIONS, { 'mrpack@1.21.1': scope.baselineByName['azyron-client-2.1.0+mc1.21.1.mrpack'] + 5 }),
    BASELINE,
  );
  assert.equal(packOnly.byKind.jar, 0);
  assert.equal(packOnly.byKind.mrpack, 5);
});

test('never shows a negative number if GitHub reports less than the snapshot', () => {
  const result = computeSinceLaunch(v2Release(V2_VERSIONS), BASELINE);
  assert.equal(result.total, 0);
  assert.equal(result.perAsset.every((p) => p.since >= 0), true);
  assert.equal(result.perAsset.every((p) => p.clamped), true);
});

test('a file published after the baseline counts from zero', () => {
  const release = {
    tag: 'azyronclient-v2.1.0',
    assets: [
      ...v2Release(V2_VERSIONS).assets,
      { id: 424242, name: 'azyronclient-2.1.0+mc1.22.jar', downloads: 3 },
    ],
  };
  const result = computeSinceLaunch(release, BASELINE);
  assert.equal(result.total, 3, 'an asset absent from the snapshot has a baseline of 0');
});

test('without a baseline the UI is told, rather than shown a wrong number', () => {
  assert.equal(computeSinceLaunch(v2Release(V2_VERSIONS), null).hasBaseline, false);
});

test('baseline falls back to file names when asset ids change', () => {
  const scope = BASELINE.scopes['azyronclient-v2.1.0'];
  const base = scope.baselineByName['azyronclient-2.1.0+mc1.21.11.jar'];
  const result = computeSinceLaunch(
    {
      tag: 'azyronclient-v2.1.0',
      assets: [{ id: 999999, name: 'azyronclient-2.1.0+mc1.21.11.jar', downloads: base + 2 }],
    },
    BASELINE,
  );
  assert.equal(result.byKind.jar, 2, 'id changed → matched by file name');
});

test('summariseKinds totals every version of a kind', () => {
  const perAsset = [
    { kind: 'jar', since: 1, live: 10 },
    { kind: 'jar', since: 2, live: 20 },
    { kind: 'mrpack', since: 4, live: 40 },
  ];
  const { byKind, liveByKind } = summariseKinds(perAsset);
  assert.deepEqual(byKind, { jar: 3, mrpack: 4 });
  assert.deepEqual(liveByKind, { jar: 30, mrpack: 40 });
});

test('malformed baselines are rejected instead of producing wrong numbers', () => {
  assert.equal(parseBaseline(null), null);
  assert.equal(parseBaseline({}), null);
  assert.equal(parseBaseline({ baseline: {} }), null);
  assert.equal(parseBaseline({ nonsense: true }), null);
});

test('the baseline URL is relative so it works under /Azyron-Website/', () => {
  assert.equal(BASELINE_URL, './data/counter-baseline.json');
  assert.ok(!BASELINE_URL.startsWith('/'), 'must not be root-absolute');
});

test('the counter is not hardcoded anywhere in the shipped JS', () => {
  const app = readFileSync(new URL('../docs/assets/js/app.js', import.meta.url), 'utf8');
  const counter = readFileSync(new URL('../docs/assets/js/counter.js', import.meta.url), 'utf8');
  assert.ok(!/totalDownloads['"]?\s*[,)]\s*['"]?\d{2,}/.test(app));
  assert.ok(!/Math\.random/.test(app), 'counter must never be randomised');
  assert.ok(!/Math\.random/.test(counter), 'counter must never be randomised');
});

/* ------------------------------------------------------- the shipped file */

test('the shipped baseline is an exact, self-consistent snapshot', async () => {
  const raw = JSON.parse(
    await readFile(new URL('../docs/data/counter-baseline.json', import.meta.url), 'utf8'),
  );
  for (const [tag, scope] of Object.entries(raw.scopes)) {
    assert.match(scope.launchedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, `${tag}: launchedAt must be UTC`);
    const byIdTotal = Object.values(scope.baseline).reduce((a, b) => a + b, 0);
    assert.equal(byIdTotal, scope.baselineTotal, `${tag}: baselineTotal must equal the per-asset snapshot`);
    assert.equal(
      Object.values(scope.baselineByKind).reduce((a, b) => a + b, 0),
      scope.baselineTotal,
      `${tag}: per-kind totals must agree with the overall total`,
    );
    for (const [name, count] of Object.entries(scope.baselineByName)) {
      assert.ok(Object.values(scope.baseline).includes(count), `${tag}: ${name} has no matching per-id entry`);
    }
  }
  // the legacy top-level fields mirror the current scope
  assert.equal(raw.baselineTotal, raw.scopes[raw.currentTag].baselineTotal);
  assert.deepEqual(raw.baseline, raw.scopes[raw.currentTag].baseline);
});

test('a re-baseline never makes the counter go backwards or negative', async () => {
  const raw = JSON.parse(
    await readFile(new URL('../docs/data/counter-baseline.json', import.meta.url), 'utf8'),
  );
  const parsed = parseBaseline(raw);
  const scope = raw.scopes['azyronclient-v2.1.0'];

  // one real download after the baseline on two different Minecraft versions
  const bumped = computeSinceLaunch(
    {
      tag: 'azyronclient-v2.1.0',
      assets: [
        { id: 791404449, name: 'azyron-client-2.1.0+mc1.21.1.mrpack', downloads: scope.baselineByName['azyron-client-2.1.0+mc1.21.1.mrpack'] + 1 },
        { id: 791404565, name: 'azyronclient-2.1.0+mc1.21.11.jar', downloads: scope.baselineByName['azyronclient-2.1.0+mc1.21.11.jar'] + 1 },
      ],
    },
    parsed,
  );
  assert.equal(bumped.total, 2);

  // GitHub ever reporting fewer than the baseline clamps to 0, never negative
  const lower = computeSinceLaunch(
    { tag: 'azyronclient-v2.1.0', assets: [{ id: 791404565, name: 'azyronclient-2.1.0+mc1.21.11.jar', downloads: 0 }] },
    parsed,
  );
  assert.equal(lower.total, 0);
  assert.ok(lower.perAsset[0].clamped, 'must report the clamp instead of lying');
});
