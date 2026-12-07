/**
 * Team progress across checkpoints: each team's Adoption and Sponsorship
 * score at every checkpoint where its result is reported, plus a straight
 * line of best fit (least squares over checkpoint order) to show whether it
 * is rising or falling. Pure, so it runs under `node --test`.
 *
 * Teams below the minimum group size at a checkpoint arrive with null
 * scores from the dashboard API (already withheld for confidentiality), so
 * they simply have no point there.
 */

/** Change per checkpoint (in points) above which a trend counts as moving. */
export const TREND_FLAT_BAND = 0.5;

/** Team rows from one dashboard payload, reported teams only. */
export function teamsFromDashboard(payload) {
  const rows = Array.isArray(payload?.byManager) ? payload.byManager : [];
  return rows
    .filter((row) => row && row.sampleSizeMet !== false)
    .map((row) => ({
      key: String(row.managerEmail || row.managerId || row.teamName || '').trim().toLowerCase(),
      label: String(row.teamName || row.managerName || row.managerEmail || 'Team').trim(),
      adoption: Number.isFinite(row.adoptionScore) ? row.adoptionScore : null,
      sponsorship: Number.isFinite(row.sponsorshipScore) ? row.sponsorshipScore : null,
    }))
    .filter((row) => row.key && (row.adoption != null || row.sponsorship != null));
}

/** Least-squares line through (x, y) points; null with fewer than two x values. */
export function lineOfBestFit(points) {
  const list = (Array.isArray(points) ? points : []).filter(
    (p) => Number.isFinite(p?.x) && Number.isFinite(p?.y)
  );
  if (new Set(list.map((p) => p.x)).size < 2) return null;
  const n = list.length;
  const meanX = list.reduce((s, p) => s + p.x, 0) / n;
  const meanY = list.reduce((s, p) => s + p.y, 0) / n;
  let num = 0;
  let den = 0;
  for (const p of list) {
    num += (p.x - meanX) * (p.y - meanY);
    den += (p.x - meanX) ** 2;
  }
  const slope = num / den;
  const intercept = meanY - slope * meanX;
  return { slope, intercept, at: (x) => intercept + slope * x };
}

export function trendDirection(slope) {
  if (!Number.isFinite(slope)) return 'none';
  if (slope >= TREND_FLAT_BAND) return 'rising';
  if (slope <= -TREND_FLAT_BAND) return 'falling';
  return 'flat';
}

/**
 * Builds per-team series for one measure ('adoption' or 'sponsorship')
 * across ordered checkpoints.
 *
 * @param {{ key: string, label: string, teams: object[] }[]} stages ordered checkpoints
 * @returns {{ key, label, points: {x, y, stage}[], fit, direction, change }[]}
 */
export function buildTeamSeries(stages, measure) {
  const list = Array.isArray(stages) ? stages : [];
  const byTeam = new Map();
  list.forEach((stage, x) => {
    for (const team of stage?.teams || []) {
      const y = team?.[measure];
      if (!Number.isFinite(y)) continue;
      if (!byTeam.has(team.key)) byTeam.set(team.key, { key: team.key, label: team.label, points: [] });
      const entry = byTeam.get(team.key);
      entry.label = team.label || entry.label;
      entry.points.push({ x, y, stage: stage.label });
    }
  });
  return [...byTeam.values()]
    .map((team) => {
      const fit = lineOfBestFit(team.points);
      return {
        ...team,
        fit,
        direction: fit ? trendDirection(fit.slope) : 'none',
        change: fit ? Math.round(fit.slope * 10) / 10 : null,
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * The teams worth pointing at first: the `count` biggest risers and the
 * `count` biggest fallers by trend slope. Flat and single-checkpoint teams
 * are never featured.
 *
 * @param {{ key: string, direction: string, change: number|null }[]} series
 * @returns {Set<string>} featured team keys
 */
export function biggestMovers(series, count = 2) {
  const list = (Array.isArray(series) ? series : []).filter((s) => Number.isFinite(s?.change));
  const rising = list.filter((s) => s.direction === 'rising').sort((a, b) => b.change - a.change).slice(0, count);
  const falling = list.filter((s) => s.direction === 'falling').sort((a, b) => a.change - b.change).slice(0, count);
  return new Set([...rising, ...falling].map((s) => s.key));
}

/**
 * Spreads end-of-line labels apart vertically so they don't overlap.
 *
 * @param {{ key: string, y: number }[]} labels desired positions (SVG units)
 * @param {number} gap minimum distance between labels
 * @returns {Map<string, number>} adjusted y per key
 */
export function spreadLabels(labels, gap = 13) {
  const sorted = [...labels].sort((a, b) => a.y - b.y);
  const out = new Map();
  let prev = -Infinity;
  for (const l of sorted) {
    const y = Math.max(l.y, prev + gap);
    out.set(l.key, y);
    prev = y;
  }
  return out;
}

/**
 * Event mode: a distinct colour for each team so lines are easy to tell apart.
 * The palette order is shuffled so neighbouring teams (alphabetically) get
 * contrasting colours; assignment is stable for the same set of teams.
 */
export const TEAM_PALETTE = [
  '#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd', '#8c564b',
  '#e377c2', '#17becf', '#bcbd22', '#393b79', '#ad494a', '#637939',
  '#7b4173', '#3182bd', '#e6550d', '#31a354',
];

export function teamColourMap(keys) {
  const unique = Array.from(new Set((keys || []).map(String))).sort((a, b) => a.localeCompare(b));
  const map = new Map();
  unique.forEach((key, i) => map.set(key, TEAM_PALETTE[i % TEAM_PALETTE.length]));
  return map;
}

/** Checkpoint kind from its label or key: 'pre', 'during' or 'post'. */
export function stageKind(stage) {
  const text = `${stage?.label || ''} ${stage?.key || ''}`.toLowerCase();
  if (/\bpre\b|^pre/.test(text)) return 'pre';
  if (/post|completed/.test(text)) return 'post';
  return 'during';
}

/** Event mode notation for a result that cannot be shown yet. */
export const NOT_YET = 'N/A';
export const NOT_YET_TITLE = 'Not available yet: fewer than 5 responses so far';
