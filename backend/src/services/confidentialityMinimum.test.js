import test from 'node:test';
import assert from 'node:assert/strict';
import {
  minimumDetail,
  minimumForStageRows,
  minimumToPromise,
  normalizeSmallOrgSetting,
  STANDARD_MINIMUM,
  SMALL_ORG_MINIMUM,
} from './confidentialityMinimum.js';

const ON = { smallOrgMinimum: { enabled: true, enabledAt: '2026-11-24T00:00:00.000Z' } };

test('standard minimum is 5 and the small-organisation minimum is 3', () => {
  assert.equal(STANDARD_MINIMUM, 5);
  assert.equal(SMALL_ORG_MINIMUM, 3);
});

test('setting off: always 5, whatever was promised', () => {
  assert.equal(minimumForStageRows({}, []), 5);
  assert.equal(minimumForStageRows({}, [{ promised_min_group_size: 3 }]), 5);
  assert.equal(minimumToPromise({}, []), 5);
});

const done = (promise, extra = {}) => ({ promised_min_group_size: promise, completed_at: '2026-11-25T00:00:00Z', ...extra });

test('setting on: a group where everyone was told 3 reports at 3', () => {
  assert.equal(minimumForStageRows(ON, []), 3);
  assert.equal(minimumForStageRows(ON, [done(3), done(3)]), 3);
});

test('a completed response told 5 (or from before promises were recorded) keeps the group at 5', () => {
  assert.equal(minimumForStageRows(ON, [done(3), done(5)]), 5);
  assert.equal(minimumForStageRows(ON, [done(3), done(null)]), 5);
  assert.equal(minimumForStageRows(ON, [done(3), done(null, { source_type: 'employee' })]), 5);
});

test('an unfinished response told 5 does not hold the group at 5', () => {
  assert.equal(minimumForStageRows(ON, [done(3), done(3), { promised_min_group_size: 5 }]), 3);
  assert.equal(minimumForStageRows(ON, [done(3), { promised_min_group_size: null }]), 3);
  assert.equal(minimumForStageRows(ON, [done(3), { source_type: 'employee' }]), 3);
});

test('minimumDetail counts the completed responses holding the group at 5', () => {
  assert.deepEqual(minimumDetail(ON, [done(3), done(5), done(null), { promised_min_group_size: 5 }]), {
    minimum: 5,
    enabled: true,
    heldByCount: 2,
  });
  assert.deepEqual(minimumDetail({}, [done(3)]), { minimum: 5, enabled: false, heldByCount: 0 });
});

test('new respondents are told 5 only when a completed response already holds the group at 5', () => {
  assert.equal(minimumToPromise(ON, []), 3);
  assert.equal(minimumToPromise(ON, [done(3)]), 3);
  assert.equal(minimumToPromise(ON, [{ promised_min_group_size: null }]), 3);
  assert.equal(minimumToPromise(ON, [{ promised_min_group_size: 5 }]), 3);
  assert.equal(minimumToPromise(ON, [done(5)]), 5);
});

test('normalise rejects malformed settings', () => {
  assert.deepEqual(normalizeSmallOrgSetting('yes'), { enabled: false, enabledAt: null });
  assert.equal(normalizeSmallOrgSetting({ enabled: true }).enabled, true);
});
