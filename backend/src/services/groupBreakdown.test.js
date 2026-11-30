import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGroupBreakdown } from './groupBreakdown.js';

function staff(managerId, adoption, sponsorship, dim = 3) {
  return {
    role: 'employee',
    manager_invite_id: managerId,
    scored: {
      valid: true,
      adoption,
      sponsorship,
      dimensions: ['1A', '1B', '1C', '1D', '2A', '2B', '2C', '2D'].map((id) => ({ id, average: dim })),
    },
  };
}

const managers = [
  { id: 'm1', groupValues: ['Clinical', 'Team A'] },
  { id: 'm2', groupValues: ['Clinical', 'Team B'] },
  { id: 'm3', groupValues: ['Corporate', 'Team C'] },
];

function run(rows, minSampleSize = 5) {
  return buildGroupBreakdown({
    completedRows: rows,
    managers,
    levelLabels: ['Division', 'Team'],
    scoreRow: (row) => row.scored,
    quadrantFor: (a, s) => (a >= 28 && s >= 28 ? 'Optimal' : 'High Risk'),
    minSampleSize,
  });
}

test('a division of small teams is reported while each team stays withheld', () => {
  const rows = [
    ...Array.from({ length: 3 }, () => staff('m1', 30, 30)),
    ...Array.from({ length: 3 }, () => staff('m2', 20, 20)),
  ];
  const [division, team] = run(rows);
  const clinical = division.groups.find((g) => g.name === 'Clinical');
  assert.equal(clinical.staffCount, 6);
  assert.equal(clinical.adoption, 25);
  assert.equal(clinical.quadrant, 'High Risk');
  assert.equal(team.groups.find((g) => g.name === 'Team A').adoption, null, 'team of 3 withheld');
  assert.equal(team.groups.find((g) => g.name === 'Team A').sampleSizeMet, false);
});

test('managers own answers are not counted and dimensions are averaged', () => {
  const rows = [
    ...Array.from({ length: 5 }, () => staff('m3', 32, 30, 4)),
    { role: 'admin', invite_id: 'm3', scored: { valid: true, adoption: 8, sponsorship: 8, dimensions: [] } },
  ];
  const [division] = run(rows);
  const corporate = division.groups.find((g) => g.name === 'Corporate');
  assert.equal(corporate.staffCount, 5);
  assert.equal(corporate.adoption, 32);
  assert.equal(corporate.dimensions['2D'], 4);
  assert.equal(corporate.quadrant, 'Optimal');
});

test('no business levels configured means no breakdown', () => {
  assert.deepEqual(
    buildGroupBreakdown({ completedRows: [], managers, levelLabels: [], scoreRow: () => null, quadrantFor: () => '', minSampleSize: 5 }),
    []
  );
});
