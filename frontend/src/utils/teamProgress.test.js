import test from 'node:test';
import assert from 'node:assert/strict';
import { teamsFromDashboard, lineOfBestFit, trendDirection, buildTeamSeries } from './teamProgress.js';

test('teamsFromDashboard keeps reported teams and drops withheld ones', () => {
  const teams = teamsFromDashboard({
    byManager: [
      { managerEmail: 'A@x.test', teamName: 'Distillery', adoptionScore: 24, sponsorshipScore: 20, sampleSizeMet: true },
      { managerEmail: 'b@x.test', teamName: 'Sales', adoptionScore: null, sponsorshipScore: null, sampleSizeMet: false },
    ],
  });
  assert.deepEqual(teams, [{ key: 'a@x.test', label: 'Distillery', adoption: 24, sponsorship: 20 }]);
  assert.deepEqual(teamsFromDashboard(null), []);
});

test('line of best fit matches least squares', () => {
  const fit = lineOfBestFit([{ x: 0, y: 20 }, { x: 1, y: 24 }, { x: 2, y: 25 }]);
  assert.equal(Math.round(fit.slope * 100) / 100, 2.5);
  assert.equal(Math.round(fit.at(0) * 100) / 100, 20.5);
  assert.equal(lineOfBestFit([{ x: 1, y: 20 }]), null, 'one checkpoint is not a trend');
});

test('direction bands: rising, flat, falling', () => {
  assert.equal(trendDirection(2), 'rising');
  assert.equal(trendDirection(0.2), 'flat');
  assert.equal(trendDirection(-1), 'falling');
  assert.equal(trendDirection(NaN), 'none');
});

test('series match teams across checkpoints and skip withheld points', () => {
  const stages = [
    { label: 'Pre', teams: [{ key: 'a', label: 'Distillery', adoption: 20 }, { key: 'b', label: 'Sales', adoption: 30 }] },
    { label: 'During', teams: [{ key: 'a', label: 'Distillery', adoption: 24 }] },
    { label: 'Post', teams: [{ key: 'a', label: 'Distillery', adoption: 28 }, { key: 'b', label: 'Sales', adoption: 26 }] },
  ];
  const series = buildTeamSeries(stages, 'adoption');
  const distillery = series.find((s) => s.key === 'a');
  const sales = series.find((s) => s.key === 'b');
  assert.deepEqual(distillery.points.map((p) => p.x), [0, 1, 2]);
  assert.equal(distillery.direction, 'rising');
  assert.equal(distillery.change, 4);
  assert.deepEqual(sales.points.map((p) => p.stage), ['Pre', 'Post'], 'During withheld');
  assert.equal(sales.direction, 'falling');
});

test('biggestMovers picks the steepest risers and fallers only', async () => {
  const { biggestMovers } = await import('./teamProgress.js');
  const s = (key, direction, change) => ({ key, direction, change });
  const got = biggestMovers([
    s('a', 'rising', 3), s('b', 'rising', 1), s('c', 'rising', 2),
    s('d', 'falling', -1), s('e', 'falling', -4), s('f', 'flat', 0.1), s('g', 'none', null),
  ]);
  assert.deepEqual([...got].sort(), ['a', 'c', 'd', 'e']);
});

test('spreadLabels keeps labels at least the gap apart', async () => {
  const { spreadLabels } = await import('./teamProgress.js');
  const got = spreadLabels([{ key: 'a', y: 100 }, { key: 'b', y: 104 }, { key: 'c', y: 200 }], 13);
  assert.equal(got.get('a'), 100);
  assert.equal(got.get('b'), 113);
  assert.equal(got.get('c'), 200);
});

import { teamColourMap, stageKind, TEAM_PALETTE } from './teamProgress.js';

test('teamColourMap gives each team a distinct, stable colour', () => {
  const a = teamColourMap(['Team B', 'Team A', 'Team C']);
  const b = teamColourMap(['Team C', 'Team A', 'Team B', 'Team A']);
  assert.equal(a.get('Team A'), TEAM_PALETTE[0]);
  assert.equal(new Set(a.values()).size, 3);
  assert.deepEqual([...a.entries()].sort(), [...b.entries()].sort());
});

test('stageKind reads pre, during and post from labels', () => {
  assert.equal(stageKind({ key: 'pre', label: 'Pre-Change' }), 'pre');
  assert.equal(stageKind({ key: 'during:abc', label: 'During-Change' }), 'during');
  assert.equal(stageKind({ key: 'post', label: 'Post-Change' }), 'post');
});
