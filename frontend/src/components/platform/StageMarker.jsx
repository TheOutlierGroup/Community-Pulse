/**
 * Event mode chart markers: one shape per kind of checkpoint, so a point's
 * stage reads at a glance. Pre = square, every During = triangle, Post = star.
 */

function starPoints(cx, cy, outer, inner) {
  const pts = [];
  for (let i = 0; i < 10; i += 1) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (Math.PI / 5) * i - Math.PI / 2;
    pts.push(`${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`);
  }
  return pts.join(' ');
}

export function StageMarker({ kind, cx, cy, size = 4, colour, className = '', style, children }) {
  const common = { className: `stage-marker ${className}`.trim(), fill: colour, style };
  if (kind === 'pre') {
    return (
      <rect {...common} x={cx - size} y={cy - size} width={size * 2} height={size * 2} rx={1}>
        {children}
      </rect>
    );
  }
  if (kind === 'post') {
    return (
      <polygon {...common} points={starPoints(cx, cy, size * 1.45, size * 0.62)}>
        {children}
      </polygon>
    );
  }
  const h = size * 1.25;
  return (
    <polygon {...common} points={`${cx},${cy - h} ${cx + h},${cy + h * 0.8} ${cx - h},${cy + h * 0.8}`}>
      {children}
    </polygon>
  );
}

const LEGEND = [
  ['pre', 'Pre'],
  ['during', 'During'],
  ['post', 'Post'],
];

export function StageLegend({ kinds }) {
  const shown = LEGEND.filter(([kind]) => !kinds || kinds.includes(kind));
  return (
    <ul className="stage-legend" aria-label="Checkpoint markers">
      {shown.map(([kind, label]) => (
        <li key={kind}>
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <StageMarker kind={kind} cx={7} cy={7.5} size={4} colour="currentColor" />
          </svg>
          {label}
        </li>
      ))}
    </ul>
  );
}
