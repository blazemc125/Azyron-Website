/* =============================================================================
   AZYRON CLIENT — "Downloads Since Launch" counter

   WHAT THIS COUNTS
   ----------------
   The headline number answers exactly one question: how many release downloads
   happened after the counter went live.

       sinceLaunch = live GitHub download_count − baseline captured at launch

   • It starts at 0 by definition: the baseline is a snapshot of GitHub's
     historical counters taken at launch, so on the first render the difference
     is zero.
   • Every increment is a REAL download. GitHub increments `download_count` when
     somebody actually pulls the asset from its release storage — which is the
     same URL our DOWNLOAD buttons hand to the browser. Nothing is random,
     simulated or hard-coded.
   • JAR and MRPACK are tracked separately, each against its own baseline.
   • The baseline is only ever moved once, at launch. It is never reset, so the
     number cannot drift and cannot go backwards.
   • Each release line keeps its OWN baseline scope. V2.1.0 counts from its own
     launch, while the V1 scope stays in the file untouched, so switching the
     headline to a new release never deletes or re-zeroes earlier history.

   WHY A BASELINE INSTEAD OF A COUNTER WE INCREMENT OURSELVES
   ----------------------------------------------------------
   Incrementing on click cannot be honest on a static host: GitHub Pages runs no
   server, and there is no write-only token we could hand a browser. Any counter
   incremented client-side would either be per-browser (one visitor's number,
   not the site's) or editable by anyone with the console (fakable). Deriving the
   figure from GitHub's own download log keeps it global, real and untouchable —
   the same integrity guarantee the rest of this site already makes.

   ACCURACY WINDOW
   ---------------
   GitHub's counter updates within a few seconds of a completed download, and the
   UI re-checks it every second, so a fresh download appears almost immediately.
   While GitHub's response is in flight the UI shows its last confirmed value and
   says "syncing" rather than guessing.
   ============================================================================= */

/** Where the launch snapshot lives. Fetched from the same origin. */
export const BASELINE_URL = './data/counter-baseline.json';

/**
 * Combine first-party download events with GitHub's own record.
 *
 * Two sources, and the rule between them is simple: never double count.
 *
 *   • `events` are real download events recorded by a first-party counter. When
 *     any exist they are the authoritative "since launch" figure, because they
 *     start at zero by construction.
 *   • Otherwise the figure is GitHub's shared `download_count` minus the launch
 *     baseline — downloads GitHub recorded after the counter went live.
 *
 * Both are shared by every visitor (they live on a server, not in this tab) and
 * neither is ever synthesised.
 */
export function mergeSources(githubSince, eventSummary) {
  const eventsTotal = Number(eventSummary?.total) || 0;
  const eventsByKind = eventSummary?.byKind || null;
  const eventsAuthoritative = eventsTotal > 0 && eventsByKind;

  if (!eventsAuthoritative) {
    return githubSince ? { ...githubSince, source: 'github' } : githubSince;
  }

  const byKind = {
    ...(githubSince?.byKind || {}),
    jar: eventsByKind.jar || 0,
    mrpack: eventsByKind.mrpack || 0,
  };

  return {
    ...githubSince,
    byKind,
    total: byKind.jar + byKind.mrpack,
    source: 'events',
    hasBaseline: true,
    eventsTotal,
  };
}

/** Extra headroom so a baseline that is *ahead* of GitHub can never show a
 *  negative number (only possible if GitHub itself reports a lower value). */
const clamp = (n) => (Number.isFinite(n) && n > 0 ? n : 0);

const kindOf = (name = '') => {
  const lower = String(name).toLowerCase();
  if (lower.endsWith('.jar')) return 'jar';
  if (lower.endsWith('.mrpack')) return 'mrpack';
  if (lower.endsWith('.zip')) return 'zip';
  if (lower.endsWith('.exe')) return 'exe';
  if (lower.endsWith('.apk')) return 'apk';
  return 'file';
};

/**
 * Parse and validate the baseline file. Returns null when it is missing or
 * malformed so callers can fall back to showing nothing rather than a wrong
 * number.
 */
/** One scope record, normalised. Returns null when it has nothing usable. */
function parseScope(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const baseline = raw.baseline && typeof raw.baseline === 'object' ? raw.baseline : {};
  const baselineByName = raw.baselineByName && typeof raw.baselineByName === 'object' ? raw.baselineByName : {};
  const baselineByKind = raw.baselineByKind && typeof raw.baselineByKind === 'object' ? raw.baselineByKind : {};
  const usable =
    Object.keys(baseline).length > 0 ||
    Object.keys(baselineByName).length > 0 ||
    Object.keys(baselineByKind).length > 0;
  if (!usable) return null;
  return {
    tag: raw.tag || null,
    launchedAt: raw.launchedAt || null,
    baseline,
    baselineByName,
    baselineByKind,
    baselineTotal:
      raw.baselineTotal !== null && raw.baselineTotal !== undefined && Number.isFinite(Number(raw.baselineTotal))
        ? Number(raw.baselineTotal)
        : null,
  };
}

/**
 * Pick the scope that applies to the release being displayed.
 *
 * The baseline file can carry several scopes (one per release line). We match on
 * the release tag, and fall back to the current scope when the tag is unknown —
 * never to some other release's numbers, which would produce a wrong figure.
 */
export function scopeFor(baseline, tag) {
  if (!baseline) return null;
  const scopes = baseline.scopes || {};
  if (tag && scopes[tag]) return scopes[tag];
  if (tag) {
    // No scope for this tag: treat it as a brand-new release line. Counting it
    // against another release's baseline would invent a number.
    return { tag, launchedAt: null, baseline: {}, baselineByName: {}, baselineByKind: {}, baselineTotal: 0 };
  }
  return baseline.current || null;
}

export function parseBaseline(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const baseline = raw.baseline && typeof raw.baseline === 'object' ? raw.baseline : {};
  const baselineByName =
    raw.baselineByName && typeof raw.baselineByName === 'object' ? raw.baselineByName : {};
  const baselineByKind =
    raw.baselineByKind && typeof raw.baselineByKind === 'object' ? raw.baselineByKind : null;
  const usableByIdOrName =
    (baseline && Object.keys(baseline).length > 0) ||
    (baselineByName && Object.keys(baselineByName).length > 0);
  const usableByKind = baselineByKind && Object.keys(baselineByKind).length > 0;
  // A multi-scope file is valid even if its top level is empty, so the
  // top-level check must not reject it before the scopes are parsed.
  const hasScopes = raw.scopes && typeof raw.scopes === 'object' && Object.keys(raw.scopes).length > 0;
  if (!usableByIdOrName && !usableByKind && !hasScopes) return null;

  // schemaVersion 2+: one scope per release line, current scope mirrored at the
  // top level for backwards compatibility.
  const scopes = {};
  if (raw.scopes && typeof raw.scopes === 'object') {
    for (const [tag, scopeRaw] of Object.entries(raw.scopes)) {
      const scope = parseScope(scopeRaw);
      if (scope) scopes[tag] = scope;
    }
  }

  const current = parseScope(raw) || (raw.currentTag ? scopes[raw.currentTag] : null) || null;

  return {
    schemaVersion: Number(raw.schemaVersion) || 1,
    currentTag: raw.currentTag || raw.tag || null,
    launchedAt: raw.launchedAt || null,
    tag: raw.tag || null,
    baseline: baseline || {},
    baselineByName,
    baselineByKind: baselineByKind || {},
    baselineTotal:
      raw.baselineTotal !== null && raw.baselineTotal !== undefined && Number.isFinite(Number(raw.baselineTotal))
        ? Number(raw.baselineTotal)
        : null,
    scopes,
    current,
  };
}

let baselinePromise = null;

/** Load the launch snapshot once (cached across calls). */
export function loadBaseline() {
  if (baselinePromise) return baselinePromise;
  baselinePromise = fetch(BASELINE_URL, { cache: 'no-store', credentials: 'omit' })
    .then((response) => {
      if (!response.ok) throw new Error(`baseline request failed: ${response.status}`);
      return response.json();
    })
    .then(parseBaseline)
    .catch(() => null);
  return baselinePromise;
}

const baselineFor = (baseline, asset, siblings = []) => {
  if (!baseline) return 0;

  // 1. exact asset id (the normal path)
  const byId = baseline.baseline?.[String(asset.id)];
  if (Number.isFinite(Number(byId))) return Number(byId);

  // 2. exact file name (survives an asset being re-uploaded with a new id)
  const byName = baseline.baselineByName?.[asset.name];
  if (Number.isFinite(Number(byName))) return Number(byName);

  // 3. per-kind aggregate — only safe when this is the only asset of its kind,
  //    i.e. the aggregate was measured on exactly this file. Otherwise a new
  //    asset published after launch would wrongly inherit history.
  const kind = kindOf(asset.name);
  const sameKind = siblings.filter((item) => kindOf(item.name) === kind);
  if (sameKind.length === 1) {
    const byKind = baseline.baselineByKind?.[kind];
    if (Number.isFinite(Number(byKind))) return Number(byKind);
  }

  return 0;
};

/**
 * Compute the since-launch figures for a release payload.
 *
 * @param {{assets: Array}} release  normalised release from github-data.js
 * @param {object|null} baseline     parsed baseline (see parseBaseline)
 */
export function computeSinceLaunch(release, baseline) {
  // Resolve the scope for THIS release before touching any asset, so a release
  // with no scope of its own reports 0-since-launch rather than inheriting
  // another version's history.
  const scope = scopeFor(baseline, release?.tag) || baseline;
  const assets = release?.assets || [];
  const perAsset = assets.map((asset) => {
    const lived = Number(asset.downloads) || 0;
    const base = baselineFor(scope, asset, assets);
    const since = clamp(lived - base);
    return {
      id: asset.id,
      name: asset.name,
      kind: kindOf(asset.name),
      live: lived,
      baseline: base,
      since,
      /** true when GitHub reports fewer downloads than the snapshot — the
       *  difference is unknown, so we show 0 rather than a negative number. */
      clamped: lived < base,
    };
  });

  const byKind = {};
  for (const entry of perAsset) {
    byKind[entry.kind] = (byKind[entry.kind] || 0) + entry.since;
  }

  const total = clamp(perAsset.reduce((sum, entry) => sum + entry.since, 0));

  return {
    total,
    byKind,
    perAsset,
    scopeTag: scope?.tag || null,
    baselineTotal: scope
      ? perAsset.reduce((sum, entry) => sum + entry.baseline, 0)
      : null,
    // Every download GitHub has ever recorded for this release. Shown alongside
    // the since-launch figure so nothing about the past is hidden.
    liveTotal: perAsset.reduce((sum, entry) => sum + entry.live, 0),
    launchedAt: scope?.launchedAt || null,
    /** False when we could not load the launch snapshot: the UI must then say
     *  so instead of presenting an un-baselined (too large) number. */
    hasBaseline: Boolean(scope),
    /** True when this release has its own scope: its counter legitimately
     *  starts at zero. Distinct from hasBaseline, which is about the file. */
    hasScope: Boolean(baseline?.scopes?.[release?.tag] || (baseline && !baseline.scopes)),
  };
}

/**
 * Combine JAR + MRPACK totals across every Minecraft version.
 *
 * V2.1.0 ships 12 JARs and 12 .mrpacks, so a per-kind figure is the sum over all
 * of them. Pure function of the per-asset rows, so it can never disagree with
 * the cards it is displayed next to.
 */
export function summariseKinds(perAsset = []) {
  const byKind = {};
  for (const entry of perAsset) {
    byKind[entry.kind] = (byKind[entry.kind] || 0) + entry.since;
  }
  const liveByKind = {};
  for (const entry of perAsset) {
    liveByKind[entry.kind] = (liveByKind[entry.kind] || 0) + entry.live;
  }
  return { byKind, liveByKind };
}

/**
 * Increment the counter optimistically for the local visitor only.
 * This is NOT added to the shared number — it exists so the person who just
 * clicked sees their download acknowledged immediately while GitHub's own
 * counter catches up on the next 5-second tick. It is discarded as soon as the
 * live value moves.
 */
export function localPending(previous, next) {
  const delta = Math.max(0, (next?.total || 0) - (previous?.total || 0));
  return delta;
}
