import { useMemo, useState } from 'react';
import TeamProgressChart from './TeamProgressChart.jsx';
import { StageLegend, StageMarker } from './StageMarker.jsx';
import { NOT_YET, NOT_YET_TITLE, stageKind, teamColourMap } from '../../utils/teamProgress.js';

/**
 * Event mode Trend Analysis: a summary of the nine standard sections.
 *   1 + 2  Readiness and leadership backing: quadrant map of each group's
 *          journey across checkpoints, with a scores table.
 *   3+4+7  Manager support: received / capacity sub-scores, Manager Load
 *          bands and support-chain states per checkpoint, in one matrix.
 *   5      Staff themes matrix (eight dimensions).
 *   6      Manager themes matrix (Change Saturation, Manager Wellbeing).
 *   8, 9   Left out (perception gap, divergence flags).
 * A business-level filter compares groups (for example Divisions or Teams)
 * using the server's per-group breakdown, which withholds any group below
 * the minimum number of staff responses.
 */

const STAFF_DIMENSIONS = [
  ['1A', 'Competence & capability'],
  ['1B', 'Change track record'],
  ['1C', 'Change load'],
  ['1D', 'Manager as enabler'],
  ['2A', 'Visible sponsorship'],
  ['2B', 'Walk the talk'],
  ['2C', 'Honest communication'],
  ['2D', 'Psychological safety'],
];
const MANAGER_DIMENSIONS = [
  ['1C', 'Change saturation'],
  ['2D', 'Manager wellbeing'],
];
const LOAD_BANDS = [
  ['Sustainable', 'var(--pulse-green)'],
  ['Stretched', 'var(--pulse-amber)'],
  ['At Capacity', 'var(--pulse-orange)'],
  ['Overloaded', 'var(--pulse-red)'],
];
const CHAIN_STATES = [
  ['Chain Functioning', 'Functioning', 'var(--pulse-green)'],
  ['Breaking at Manager Level', 'Breaking at managers', 'var(--pulse-amber)'],
  ['Managers Resilient, Under-Supported', 'Under-supported', 'var(--pulse-orange)'],
  ['Sponsorship Failed at Both Levels', 'Failed at both levels', 'var(--pulse-red)'],
];
const Q_MIN = 8;
const Q_MAX = 40;

function fmt(value) {
  return Number.isFinite(value) ? value.toFixed(1) : NOT_YET;
}

function heatTone(value) {
  if (!Number.isFinite(value)) return 'none';
  if (value >= 4.0) return 'h5';
  if (value >= 3.5) return 'h4';
  if (value >= 3.0) return 'h3';
  if (value >= 2.5) return 'h2';
  return 'h1';
}

function Change({ from, to, goodWhenUp = true, unit = '' }) {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return <span className="ets-change ets-na">{NOT_YET}</span>;
  const d = Math.round((to - from) * 10) / 10;
  const dir = d > 0.05 ? 'up' : d < -0.05 ? 'down' : 'flat';
  // goodWhenUp null: the move is neither good nor bad (for example Stretched).
  const tone = dir === 'flat' || goodWhenUp == null ? 'flat' : (dir === 'up') === goodWhenUp ? 'good' : 'bad';
  return (
    <span className={`ets-change ets-change--${tone}`}>
      {dir === 'up' ? '▲' : dir === 'down' ? '▼' : '■'} {d > 0 ? '+' : ''}
      {unit === '%' ? Math.round(d) : d.toFixed(1)}
      {unit}
    </span>
  );
}

const MANAGER_SUBSCORE_LINE = 14;

function pctCell(value, withheld) {
  if (withheld) return <span className="ets-na" title={NOT_YET_TITLE}>{NOT_YET}</span>;
  return `${Math.round(value || 0)}%`;
}

/** Sections 3, 4 and 7 as three small matrices with a one-line summary. */
function ManagerSupport({ checkpoints }) {
  // Latest checkpoint with manager results (a later one may still be withheld).
  const latest = [...checkpoints].reverse().find((c) => !c.managerCohortWithheld) || checkpoints[checkpoints.length - 1];
  // Change is always measured against Pre: Post if it exists, otherwise the
  // latest During. Hovering another During column compares that one instead.
  const [hoverKey, setHoverKey] = useState(null);
  const pre = checkpoints.find((c) => c.kind === 'pre') || null;
  const laterStages = checkpoints.filter((c) => c !== pre);
  const reported = laterStages.filter((c) => !c.managerCohortWithheld);
  const compare = reported.find((c) => c.key === hoverKey) || reported[reported.length - 1] || null;
  const first = pre && !pre.managerCohortWithheld ? pre : null;
  const target = compare && !compare.managerCohortWithheld ? compare : null;
  const colProps = (c) => ({
    onMouseEnter: () => setHoverKey(c.key),
    onMouseLeave: () => setHoverKey(null),
    className: compare && c.key === compare.key && reported.length > 1 ? 'ets-col--compare' : undefined,
  });
  const summary = !latest || latest.managerCohortWithheld
    ? 'Manager results are not available yet: fewer than 5 managers have responded.'
    : `${latest.shortLabel}: ${Math.round(latest.loadBands?.Sustainable || 0)}% of managers have sustainable load and ${Math.round(
        latest.loadBands?.Overloaded || 0
      )}% are overloaded. The support chain is working for ${Math.round(
        latest.chainStates?.['Chain Functioning'] || 0
      )}% of managers; it has failed at both levels for ${Math.round(
        latest.chainStates?.['Sponsorship Failed at Both Levels'] || 0
      )}%.`;
  const head = (
    <tr>
      <th />
      {checkpoints.map((c) => <th key={c.key} {...colProps(c)}>{c.shortLabel}</th>)}
      <th title="Compared with Pre. Hover a During column to compare that checkpoint.">
        {compare && pre ? `${compare.shortLabel} vs Pre` : 'Change'}
      </th>
    </tr>
  );
  return (
    <section className="card ets-card">
      <h3 className="ets-title">Manager support · Whole organisation</h3>
      <p className="ets-headline">{summary}</p>
      <div className="ets-msupport">
        <div className="ets-mblock">
          <h4 className="ets-mblock__title">Sponsorship scores</h4>
          <table className="ets-mtable">
            <thead>{head}</thead>
            <tbody>
              {[
                ['receivedAvg', 'Received from senior leaders'],
                ['capacityAvg', 'Capacity to pass it on'],
              ].map(([field, label]) => (
                <tr key={field}>
                  <td>{label}</td>
                  {checkpoints.map((c) => {
                    const v = c[field];
                    if (c.managerCohortWithheld || !Number.isFinite(v)) {
                      return <td key={c.key} {...colProps(c)}><span className="ets-na" title={NOT_YET_TITLE}>{NOT_YET}</span></td>;
                    }
                    const above = v >= MANAGER_SUBSCORE_LINE;
                    return (
                      <td key={c.key} {...colProps(c)}>
                        <span
                          className={`evb evb--${above ? 'good' : 'bad'}`}
                          title={`${above ? 'At or above' : 'Below'} the ${MANAGER_SUBSCORE_LINE}-point line (out of 20)`}
                        >
                          {v.toFixed(1)}
                        </span>
                      </td>
                    );
                  })}
                  <td><Change from={first?.[field]} to={target?.[field]} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="ets-mblock">
          <h4 className="ets-mblock__title">Manager load <span>% of managers</span></h4>
          <table className="ets-mtable">
            <thead>{head}</thead>
            <tbody>
              {LOAD_BANDS.map(([name, color], i) => (
                <tr key={name}>
                  <td><i className="ets-dot" style={{ background: color }} />{name}</td>
                  {checkpoints.map((c) => (
                    <td
                      key={c.key}
                      {...colProps(c)}
                      className={[colProps(c).className, name === 'Overloaded' && (c.loadBands?.Overloaded || 0) > 10 ? 'ets-alert' : '']
                        .filter(Boolean)
                        .join(' ') || undefined}
                    >
                      {pctCell(c.loadBands?.[name], c.managerCohortWithheld)}
                    </td>
                  ))}
                  <td>
                    <Change
                      unit="%"
                      goodWhenUp={i === 0 ? true : i === 1 ? null : false}
                      from={first?.loadBands?.[name]}
                      to={target?.loadBands?.[name]}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="ets-mblock">
          <h4 className="ets-mblock__title">Support chain <span>% of managers</span></h4>
          <table className="ets-mtable">
            <thead>{head}</thead>
            <tbody>
              {CHAIN_STATES.map(([name, short, color], i) => (
                <tr key={name}>
                  <td><i className="ets-dot" style={{ background: color }} />{short}</td>
                  {checkpoints.map((c) => (
                    <td key={c.key} {...colProps(c)}>{pctCell(c.chainStates?.[name], c.managerCohortWithheld)}</td>
                  ))}
                  <td>
                    <Change
                      unit="%"
                      goodWhenUp={i === 0}
                      from={first?.chainStates?.[name]}
                      to={target?.chainStates?.[name]}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

function QuadrantMap({ checkpoints, paths, focusKey, setFocusKey, threshold, colourFor }) {
  const W = 460;
  const H = 400;
  const M = { top: 14, right: 18, bottom: 40, left: 44 };
  const iw = W - M.left - M.right;
  const ih = H - M.top - M.bottom;
  const sx = (v) => M.left + ((Math.min(Q_MAX, Math.max(Q_MIN, v)) - Q_MIN) / (Q_MAX - Q_MIN)) * iw;
  const sy = (v) => M.top + ((Q_MAX - Math.min(Q_MAX, Math.max(Q_MIN, v))) / (Q_MAX - Q_MIN)) * ih;
  const ticks = [8, 16, 24, 32, 40];
  const ordered = [...paths].sort((a, b) => (a.key === focusKey ? 1 : 0) - (b.key === focusKey ? 1 : 0));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="ets-quad" role="img" aria-label="Adoption against sponsorship, each group's journey across checkpoints">
      <rect className="ets-quad__zone" x={sx(threshold)} y={M.top} width={sx(Q_MAX) - sx(threshold)} height={sy(threshold) - M.top} />
      {ticks.map((t) => (
        <g key={t}>
          <line className="ets-quad__grid" x1={sx(t)} x2={sx(t)} y1={M.top} y2={M.top + ih} />
          <line className="ets-quad__grid" x1={M.left} x2={M.left + iw} y1={sy(t)} y2={sy(t)} />
          <text className="ets-quad__tick" x={sx(t)} y={M.top + ih + 16} textAnchor="middle">{t}</text>
          <text className="ets-quad__tick" x={M.left - 8} y={sy(t)} dy="0.32em" textAnchor="end">{t}</text>
        </g>
      ))}
      <line className="ets-quad__threshold" x1={sx(threshold)} x2={sx(threshold)} y1={M.top} y2={M.top + ih} />
      <line className="ets-quad__threshold" x1={M.left} x2={M.left + iw} y1={sy(threshold)} y2={sy(threshold)} />
      <text className="ets-quad__corner" x={M.left + 8} y={M.top + 16}>Capable but Wary</text>
      <text className="ets-quad__corner" x={M.left + iw - 8} y={M.top + 16} textAnchor="end">Optimal</text>
      <text className="ets-quad__corner" x={M.left + 8} y={M.top + ih - 8}>High Risk</text>
      <text className="ets-quad__corner" x={M.left + iw - 8} y={M.top + ih - 8} textAnchor="end">Motivated but Lost</text>
      <text className="ets-quad__axis" x={M.left + iw / 2} y={H - 6} textAnchor="middle">Adoption readiness</text>
      <text className="ets-quad__axis" transform={`translate(12 ${M.top + ih / 2}) rotate(-90)`} textAnchor="middle">Sponsorship credibility</text>

      {ordered.map((path) => {
        const dim = focusKey && focusKey !== path.key;
        const active = focusKey === path.key || paths.length === 1;
        // Few groups: name every path; many: name the one in focus.
        const labelled = active || (!focusKey && paths.length <= 6);
        const pts = path.points;
        const last = pts[pts.length - 1];
        const colour = colourFor(path.key);
        return (
          <g
            key={path.key}
            className={`ets-quad__path${dim ? ' is-dim' : ''}${active ? ' is-active' : ''}`}
            onMouseEnter={() => setFocusKey(path.key)}
            onMouseLeave={() => setFocusKey(null)}
          >
            {pts.length > 1 ? (
              <polyline
                className="ets-quad__line"
                style={{ stroke: colour }}
                points={pts.map((p) => `${sx(p.adoption)},${sy(p.sponsorship)}`).join(' ')}
              />
            ) : null}
            {pts.map((p) => (
              <StageMarker
                key={p.stageKey}
                kind={p.kind}
                className="ets-quad__marker"
                cx={sx(p.adoption)}
                cy={sy(p.sponsorship)}
                size={4}
                colour={colour}
              >
                <title>{`${path.label} · ${p.stageLabel}: adoption ${fmt(p.adoption)}, sponsorship ${fmt(p.sponsorship)}`}</title>
              </StageMarker>
            ))}
            {labelled && last ? (
              // Near the right edge the label sits to the left of the dot so it never runs off the chart.
              <text
                className="ets-quad__label"
                style={{ fill: colour }}
                x={sx(last.adoption) > M.left + iw * 0.6 ? sx(last.adoption) - 10 : sx(last.adoption) + 10}
                y={sy(last.sponsorship) - 12}
                textAnchor={sx(last.adoption) > M.left + iw * 0.6 ? 'end' : 'start'}
              >
                {path.label.length > 22 ? `${path.label.slice(0, 21)}…` : path.label}
              </text>
            ) : null}
            {pts.map((p) => (
              <circle key={`hit-${p.stageKey}`} className="ets-quad__hit" cx={sx(p.adoption)} cy={sy(p.sponsorship)} r="12" />
            ))}
          </g>
        );
      })}
    </svg>
  );
}

export default function EventTrendSummary({ stages, levelLabels = [], threshold = 28, minSampleSize = 5 }) {
  const checkpoints = useMemo(
    () =>
      (stages || [])
        // A checkpoint with no responses yet is left out entirely.
        .filter((s) => s?.available && (s.responseCount == null || s.responseCount > 0))
        .map((s, order) => ({ ...s, order, kind: stageKind(s), shortLabel: String(s.label || '').replace(/-Change/i, '') })),
    [stages]
  );
  const levels = useMemo(() => {
    const fromData = checkpoints.find((c) => Array.isArray(c.groupLevels) && c.groupLevels.length)?.groupLevels;
    if (fromData) return fromData.map((l) => l.label);
    return levelLabels;
  }, [checkpoints, levelLabels]);

  const [level, setLevel] = useState(-1); // -1 = whole organisation
  const [groupKey, setGroupKey] = useState(''); // '' = all groups at the level
  const [focusKey, setFocusKey] = useState(null);
  const [matrixStage, setMatrixStage] = useState(null);

  const groupsAtLevel = useMemo(() => {
    if (level < 0) return [];
    const map = new Map();
    for (const c of checkpoints) {
      for (const g of c.groupLevels?.[level]?.groups || []) {
        if (!map.has(g.key)) map.set(g.key, { key: g.key, label: g.name, byStage: {} });
        map.get(g.key).byStage[c.key] = g;
      }
    }
    return [...map.values()].sort((a, b) => a.label.localeCompare(b.label));
  }, [checkpoints, level]);

  // One colour per group, shared by the readiness map and the progress chart.
  const colourMap = useMemo(() => {
    const keys = [];
    for (const c of checkpoints) {
      for (const lvl of c.groupLevels || []) for (const g of lvl.groups || []) keys.push(g.key);
      for (const t of c.teams || []) keys.push(t.key);
    }
    return teamColourMap(keys);
  }, [checkpoints]);
  const colourFor = (key) => (key === 'org' ? 'var(--accent, #3f3f46)' : colourMap.get(String(key)) || '#64748b');
  const stageKinds = [...new Set(checkpoints.map((c) => c.kind))];

  const scopeLabel =
    level < 0
      ? 'Whole organisation'
      : groupKey
        ? groupsAtLevel.find((g) => g.key === groupKey)?.label || 'Group'
        : `All ${levels[level] ? levels[level].toLowerCase() : 'group'}s`;

  // Journeys for the quadrant map.
  const paths = useMemo(() => {
    const toPoints = (getter) =>
      checkpoints
        .map((c) => ({ ...getter(c), stageKey: c.key, stageLabel: c.shortLabel, order: c.order, kind: c.kind }))
        .filter((p) => Number.isFinite(p.adoption) && Number.isFinite(p.sponsorship));
    if (level < 0) {
      return [{ key: 'org', label: 'Organisation', points: toPoints((c) => ({ adoption: c.adoptionScore, sponsorship: c.sponsorshipScore })) }];
    }
    return groupsAtLevel
      .map((g) => ({
        key: g.key,
        label: g.label,
        points: toPoints((c) => ({ adoption: g.byStage[c.key]?.adoption, sponsorship: g.byStage[c.key]?.sponsorship })),
      }))
      .filter((p) => p.points.length > 0);
  }, [checkpoints, groupsAtLevel, level]);

  const activeFocus = focusKey || (level >= 0 && groupKey ? groupKey : null);
  const selectedGroup = level >= 0 && groupKey ? groupsAtLevel.find((g) => g.key === groupKey) : null;
  // Latest checkpoint that has reportable scores (organisation or any group).
  const hasScores = (c) =>
    Number.isFinite(c.adoptionScore) || (c.groupLevels || []).some((l) => (l.groups || []).some((g) => Number.isFinite(g.adoption)));
  const latestStage = [...checkpoints].reverse().find(hasScores) || checkpoints[checkpoints.length - 1];
  // Staff themes start on Pre (the baseline); the tabs switch checkpoint.
  const matrixStageKey =
    matrixStage && checkpoints.some((c) => c.key === matrixStage)
      ? matrixStage
      : (checkpoints.find((c) => c.kind === 'pre') || checkpoints[0])?.key;

  // Team progress follows the chosen level (whole organisation: its lowest level, teams).
  const progressLevel = level >= 0 ? level : Math.max(levels.length - 1, -1);
  const progressStages = useMemo(
    () =>
      checkpoints.map((c) => ({
        ...c,
        teams:
          progressLevel >= 0
            ? (c.groupLevels?.[progressLevel]?.groups || [])
                .filter((g) => g.sampleSizeMet)
                .map((g) => ({ key: g.key, label: g.name, adoption: g.adoption, sponsorship: g.sponsorship }))
            : c.teams || [],
      })),
    [checkpoints, progressLevel]
  );

  if (checkpoints.length === 0) return null;

  const staffDimFor = (c) => (selectedGroup ? selectedGroup.byStage[c.key]?.dimensions || {} : c.dimensions?.employee || {});
  const scoreFor = (c) =>
    selectedGroup
      ? { a: selectedGroup.byStage[c.key]?.adoption, s: selectedGroup.byStage[c.key]?.sponsorship, q: selectedGroup.byStage[c.key]?.quadrant }
      : { a: c.adoptionScore, s: c.sponsorshipScore, q: c.quadrant };
  const comparingGroups = level >= 0 && !groupKey;
  // For the group table: the latest checkpoint where any group at this level is reported.
  const latestGroupStage =
    [...checkpoints].reverse().find((c) => groupsAtLevel.some((g) => Number.isFinite(g.byStage[c.key]?.adoption))) || latestStage;

  return (
    <div className="ets">
      <section className="card ets-filter" aria-label="Business level">
        <div className="ets-filter__row">
          <span className="ets-filter__label">Compare</span>
          <div className="ets-seg" role="tablist">
            {[{ id: -1, label: 'Whole organisation' }, ...levels.map((l, i) => ({ id: i, label: l }))].map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={level === opt.id}
                className={`ets-seg__btn${level === opt.id ? ' is-on' : ''}`}
                onClick={() => {
                  setLevel(opt.id);
                  setGroupKey('');
                  setFocusKey(null);
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {level >= 0 ? (
            <label className="ets-filter__select">
              <span>Show</span>
              <select value={groupKey} onChange={(e) => setGroupKey(e.target.value)}>
                <option value="">All {levels[level].toLowerCase()}s side by side</option>
                {groupsAtLevel.map((g) => (
                  <option key={g.key} value={g.key}>
                    {g.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
        <p className="ets-note">{NOT_YET} = not available yet (fewer than 5 responses so far).</p>
        {!levels.length ? (
          <p className="ets-note">No business levels are set up for this client, so results are for the whole organisation.</p>
        ) : null}
      </section>

      {/* Sections 1 + 2 */}
      <section className="card ets-card">
        <h3 className="ets-title">Readiness and leadership backing · {scopeLabel}</h3>
        <div className="ets-split">
          <div>
            <QuadrantMap
              checkpoints={checkpoints}
              paths={paths}
              focusKey={activeFocus}
              setFocusKey={setFocusKey}
              threshold={threshold}
              colourFor={colourFor}
            />
            <StageLegend kinds={stageKinds} />
          </div>
          <div className="table-wrap">
            {comparingGroups ? (
              <table className="ets-table">
                <thead>
                  <tr>
                    <th>{levels[level]}</th>
                    <th>Adoption</th>
                    <th>Sponsorship</th>
                    <th>Quadrant</th>
                    <th>Change</th>
                  </tr>
                </thead>
                <tbody>
                  {groupsAtLevel.map((g) => {
                    const latest = g.byStage[latestGroupStage.key];
                    const first = checkpoints.map((c) => g.byStage[c.key]).find((x) => x?.adoption != null);
                    return (
                      <tr
                        key={g.key}
                        className={activeFocus === g.key ? 'is-focus' : ''}
                        onMouseEnter={() => setFocusKey(g.key)}
                        onMouseLeave={() => setFocusKey(null)}
                      >
                        <td><i className="ets-dot" style={{ background: colourFor(g.key) }} />{g.label}</td>
                        <td>{fmt(latest?.adoption)}</td>
                        <td>{fmt(latest?.sponsorship)}</td>
                        <td>{latest?.quadrant && latest.quadrant !== '--' ? latest.quadrant : NOT_YET}</td>
                        <td><Change from={first?.adoption} to={latest?.adoption} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <table className="ets-table">
                <thead>
                  <tr>
                    <th>Checkpoint</th>
                    <th>Adoption</th>
                    <th>Sponsorship</th>
                    <th>Quadrant</th>
                  </tr>
                </thead>
                <tbody>
                  {checkpoints.map((c) => {
                    const sc = scoreFor(c);
                    return (
                      <tr key={c.key}>
                        <td>{c.shortLabel}</td>
                        <td>{fmt(sc.a)}</td>
                        <td>{fmt(sc.s)}</td>
                        <td>{sc.q && sc.q !== '--' ? sc.q : NOT_YET}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {comparingGroups ? <p className="ets-note">Latest checkpoint ({latestGroupStage.shortLabel}); change is adoption since the first reported checkpoint.</p> : null}
          </div>
        </div>
      </section>

      {/* Section 5 */}
      <section className="card ets-card">
        <div className="ets-card__head">
          <h3 className="ets-title">Staff themes · {scopeLabel}</h3>
          {comparingGroups ? (
            <div className="ets-seg" role="tablist" aria-label="Checkpoint">
              {checkpoints.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  role="tab"
                  aria-selected={matrixStageKey === c.key}
                  className={`ets-seg__btn${matrixStageKey === c.key ? ' is-on' : ''}`}
                  onClick={() => setMatrixStage(c.key)}
                >
                  {c.shortLabel}
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <div className="table-wrap">
          {comparingGroups ? (
            <table className="ets-matrix">
              <thead>
                <tr>
                  <th>{levels[level]}</th>
                  {STAFF_DIMENSIONS.map(([id, name]) => (
                    <th key={id} title={name}>
                      {id}
                      <span className="ets-matrix__dim">{name}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {groupsAtLevel.map((g) => {
                  const dims = g.byStage[matrixStageKey]?.dimensions || {};
                  return (
                    <tr key={g.key}>
                      <td>{g.label}</td>
                      {STAFF_DIMENSIONS.map(([id]) => (
                        <td key={id} className={`ets-heat ets-heat--${heatTone(dims[id])}`}>{fmt(dims[id])}</td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <table className="ets-matrix">
              <thead>
                <tr>
                  <th>Theme</th>
                  {checkpoints.map((c) => <th key={c.key}>{c.shortLabel}</th>)}
                  <th>Change</th>
                </tr>
              </thead>
              <tbody>
                {STAFF_DIMENSIONS.map(([id, name]) => {
                  const values = checkpoints.map((c) => staffDimFor(c)[id]);
                  const firstVal = values.find((v) => Number.isFinite(v));
                  const lastVal = [...values].reverse().find((v) => Number.isFinite(v));
                  return (
                    <tr key={id}>
                      <td><span className="ets-matrix__id">{id}</span> {name}</td>
                      {values.map((v, i) => (
                        <td key={checkpoints[i].key} className={`ets-heat ets-heat--${heatTone(v)}`}>{fmt(v)}</td>
                      ))}
                      <td><Change from={firstVal} to={lastVal} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <div className="ets-pair">
        {/* Sections 3 + 4 + 7 */}
        <ManagerSupport checkpoints={checkpoints} />

        {/* Section 6 */}
        <section className="card ets-card">
          <h3 className="ets-title">Manager themes · Whole organisation</h3>
          <div className="table-wrap">
            <table className="ets-matrix">
              <thead>
                <tr>
                  <th>Theme</th>
                  {checkpoints.map((c) => <th key={c.key}>{c.shortLabel}</th>)}
                  <th>Change</th>
                </tr>
              </thead>
              <tbody>
                {MANAGER_DIMENSIONS.map(([id, name]) => {
                  const values = checkpoints.map((c) => (c.managerCohortWithheld ? null : c.dimensions?.manager?.[id]));
                  const firstVal = values.find((v) => Number.isFinite(v));
                  const lastVal = [...values].reverse().find((v) => Number.isFinite(v));
                  return (
                    <tr key={id}>
                      <td><span className="ets-matrix__id">{id}</span> {name}</td>
                      {values.map((v, i) => (
                        <td key={checkpoints[i].key} className={`ets-heat ets-heat--${heatTone(v)}`}>{fmt(v)}</td>
                      ))}
                      <td><Change from={firstVal} to={lastVal} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <TeamProgressChart
        stages={progressStages}
        threshold={threshold}
        minSampleSize={minSampleSize}
        compact
        title={progressLevel >= 0 ? `${levels[progressLevel]} progress across checkpoints` : undefined}
        unit={progressLevel >= 0 ? String(levels[progressLevel]).toLowerCase() : 'team'}
        focusKey={level >= 0 && groupKey ? groupKey : null}
        colourFor={colourFor}
      />
    </div>
  );
}
