/**
 * Business-level breakdown for one checkpoint: Adoption, Sponsorship,
 * quadrant and the eight staff dimensions for every group at every
 * business level (for example each Division, and each Team within it).
 *
 * Team model: a staff member belongs to their manager's groups. Scores use
 * staff responses only and are withheld below the minimum group size, the
 * same rule the team table uses, so a Division of three small teams can be
 * reported even when each team on its own is withheld, without exposing
 * any single team below the floor.
 */

const STAFF_DIMENSION_IDS = ['1A', '1B', '1C', '1D', '2A', '2B', '2C', '2D'];

function round1(value) {
  return Math.round(value * 10) / 10;
}

function average(values) {
  const list = values.filter((v) => Number.isFinite(v));
  return list.length ? list.reduce((s, v) => s + v, 0) / list.length : null;
}

/**
 * @param {object} args
 * @param {object[]} args.completedRows completed responses (staff rows have role !== 'admin')
 * @param {{ id: string, groupValues: string[] }[]} args.managers manager invites with their groups
 * @param {string[]} args.levelLabels business level names, top level first
 * @param {(row: object) => object} args.scoreRow returns { valid, adoption, sponsorship, dimensions }
 * @param {(a: number, s: number) => string} args.quadrantFor quadrant label for two scores
 * @param {number} args.minSampleSize minimum staff responses per group
 */
export function buildGroupBreakdown({ completedRows, managers, levelLabels, scoreRow, quadrantFor, minSampleSize }) {
  const labels = (Array.isArray(levelLabels) ? levelLabels : []).map((l) => String(l || '').trim()).filter(Boolean);
  if (!labels.length) return [];
  const groupsByManager = new Map(
    (Array.isArray(managers) ? managers : []).map((m) => [
      String(m.id),
      (Array.isArray(m.groupValues) ? m.groupValues : []).map((v) => String(v ?? '').trim()),
    ])
  );

  const scoredStaff = (Array.isArray(completedRows) ? completedRows : [])
    .filter((row) => row && row.role !== 'admin' && row.manager_invite_id)
    .map((row) => ({ groups: groupsByManager.get(String(row.manager_invite_id)) || [], scored: scoreRow(row) }))
    .filter((entry) => entry.scored?.valid && entry.scored.adoption != null && entry.scored.sponsorship != null);

  return labels.map((label, level) => {
    const buckets = new Map();
    for (const entry of scoredStaff) {
      const path = entry.groups.slice(0, level + 1);
      if (path.length < level + 1 || path.some((v) => !v)) continue;
      const key = path.join(' > ');
      if (!buckets.has(key)) buckets.set(key, { key, path, name: path[level], entries: [] });
      buckets.get(key).entries.push(entry.scored);
    }
    const groups = [...buckets.values()]
      .map((bucket) => {
        const staffCount = bucket.entries.length;
        const met = staffCount >= minSampleSize;
        const adoption = met ? round1(average(bucket.entries.map((s) => s.adoption))) : null;
        const sponsorship = met ? round1(average(bucket.entries.map((s) => s.sponsorship))) : null;
        const dimensions = {};
        for (const id of STAFF_DIMENSION_IDS) {
          const value = met
            ? average(bucket.entries.map((s) => (s.dimensions || []).find((d) => d.id === id)?.average))
            : null;
          dimensions[id] = value == null ? null : round1(value);
        }
        return {
          key: bucket.key,
          path: bucket.path,
          name: bucket.name,
          staffCount,
          sampleSizeMet: met,
          adoption,
          sponsorship,
          quadrant: met && adoption != null && sponsorship != null ? quadrantFor(adoption, sponsorship) : null,
          dimensions,
        };
      })
      .sort((a, b) => a.key.localeCompare(b.key));
    return { level, label, groups };
  });
}
