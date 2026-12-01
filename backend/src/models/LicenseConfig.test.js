import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LICENSE_TIERS,
  LICENSE_STATUSES,
  defaultsForTier,
  isLicenseActive,
  isUnlimitedAssessments,
  assessmentsRemaining,
  publicLicenseConfig,
} from './LicenseConfig.js';

test('LICENSE_TIERS exposes Practitioner, Enterprise and Guided', () => {
  assert.deepEqual(LICENSE_TIERS, ['practitioner', 'enterprise', 'guided']);
});

test('LICENSE_STATUSES exposes the supported statuses', () => {
  assert.deepEqual(LICENSE_STATUSES, ['active', 'suspended', 'expired']);
});

test('defaultsForTier returns sensible defaults per tier', () => {
  assert.deepEqual(defaultsForTier('enterprise'), {
    adminUserLimit: 10,
    assessmentsIncluded: 12,
    respondentCap: 250,
    respondentPool: null,
  });
  assert.deepEqual(defaultsForTier('guided'), defaultsForTier('enterprise'));
  // Practitioner limits are a pool across sub-licences: respondents are a
  // total, not a per-assessment cap.
  assert.deepEqual(defaultsForTier('practitioner'), {
    adminUserLimit: 50,
    assessmentsIncluded: 64,
    respondentCap: null,
    respondentPool: 2000,
  });
  assert.equal(defaultsForTier('something-unknown').adminUserLimit, 50);
});

test('isLicenseActive treats missing rows as active and respects status/contract end', () => {
  assert.equal(isLicenseActive(null), true);
  assert.equal(isLicenseActive({ status: 'active' }), true);
  assert.equal(isLicenseActive({ status: 'suspended' }), false);
  assert.equal(isLicenseActive({ status: 'expired' }), false);
  const past = new Date(Date.now() - 1000 * 60 * 60 * 24).toISOString();
  assert.equal(isLicenseActive({ status: 'active', contract_end: past }), false);
  const future = new Date(Date.now() + 1000 * 60 * 60 * 24).toISOString();
  assert.equal(isLicenseActive({ status: 'active', contract_end: future }), true);
});

test('publicLicenseConfig serialises the row to camelCase', () => {
  const row = {
    organization_id: 'org-1',
    licence_tier: 'enterprise',
    status: 'active',
    contract_start: '2026-01-01T00:00:00.000Z',
    contract_end: '2027-01-01T00:00:00.000Z',
    assessments_included: 12,
    assessments_consumed: 3,
    respondent_cap_per_assessment: 250,
    admin_user_limit: 10,
    benchmark_access: true,
    onboarding_fee_paid: false,
    notes: 'first cohort',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
  };
  assert.deepEqual(publicLicenseConfig(row), {
    organizationId: 'org-1',
    licenseTier: 'enterprise',
    status: 'active',
    contractStart: '2026-01-01T00:00:00.000Z',
    contractEnd: '2027-01-01T00:00:00.000Z',
    assessmentsIncluded: 12,
    assessmentsConsumed: 3,
    respondentCapPerAssessment: 250,
    respondentPool: null,
    adminUserLimit: 10,
    benchmarkAccess: true,
    onboardingFeePaid: false,
    notes: 'first cohort',
    brandDisplayName: null,
    brandPrimaryColor: null,
    brandUseForDownstream: true,
    scheduledOffboardAt: null,
    purgeAfter: null,
    offboardRequestedBy: null,
    offboardReason: null,
    emailTemplateOverrides: {},
    supportEmail: null,
    supportUrl: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  });
});

test('publicLicenseConfig returns null for null input', () => {
  assert.equal(publicLicenseConfig(null), null);
});

test('isUnlimitedAssessments treats null/zero included as unlimited', () => {
  assert.equal(isUnlimitedAssessments(null), true);
  assert.equal(isUnlimitedAssessments({ assessments_included: 0 }), true);
  assert.equal(isUnlimitedAssessments({ assessments_included: null }), true);
  assert.equal(isUnlimitedAssessments({ assessments_included: 4 }), false);
});

test('assessmentsRemaining respects unlimited and capped tiers', () => {
  assert.equal(assessmentsRemaining(null), Infinity);
  assert.equal(assessmentsRemaining({ assessments_included: 0, assessments_consumed: 0 }), Infinity);
  assert.equal(
    assessmentsRemaining({ assessments_included: 4, assessments_consumed: 1 }),
    3
  );
  assert.equal(
    assessmentsRemaining({ assessments_included: 4, assessments_consumed: 4 }),
    0
  );
  assert.equal(
    assessmentsRemaining({ assessments_included: 4, assessments_consumed: 10 }),
    0
  );
});

// A tester created a client, switched Rhythm Engine on, and the licence
// came up as Practitioner. Practitioner is the licensee tier only; a
// client org must never land on it silently.
import {
  defaultTierForOrgKind,
  tierAllowedForOrgKind,
  resolveLicenceTierForSave,
} from './LicenseConfig.js';

test('defaultTierForOrgKind never gives a client org Practitioner', () => {
  assert.equal(defaultTierForOrgKind('client'), 'guided');
  assert.equal(defaultTierForOrgKind('client', { portalTier: 'standard' }), 'guided');
  assert.equal(defaultTierForOrgKind('client', { portalTier: 'enterprise' }), 'enterprise');
  assert.equal(defaultTierForOrgKind('licensee'), 'practitioner');
});

test('tierAllowedForOrgKind refuses Practitioner for clients only', () => {
  assert.equal(tierAllowedForOrgKind('client', 'practitioner'), false);
  assert.equal(tierAllowedForOrgKind('client', 'enterprise'), true);
  assert.equal(tierAllowedForOrgKind('client', 'guided'), true);
  // Retired sizes still map onto Enterprise (older field history).
  assert.equal(tierAllowedForOrgKind('client', 'enterprise_unlimited'), true);
  assert.equal(tierAllowedForOrgKind('licensee', 'practitioner'), true);
  assert.equal(tierAllowedForOrgKind('client', 'bogus'), false);
});

test('first licence save for a client with no row requires an explicit tier', () => {
  const r = resolveLicenceTierForSave({ orgKind: 'client', hasExistingRow: false, requestedTier: undefined });
  assert.match(r.error, /Choose a Guided or Enterprise licence/);
  assert.equal(r.createTier, undefined);
  const blank = resolveLicenceTierForSave({ orgKind: 'client', hasExistingRow: false, requestedTier: '' });
  assert.ok(blank.error);
});

test('first licence save for a client creates the row at the chosen Enterprise tier', () => {
  assert.deepEqual(
    resolveLicenceTierForSave({ orgKind: 'client', hasExistingRow: false, requestedTier: 'enterprise' }),
    { createTier: 'enterprise' }
  );
  // A retired size from an older client maps onto the single tier.
  assert.deepEqual(
    resolveLicenceTierForSave({ orgKind: 'client', hasExistingRow: false, requestedTier: 'enterprise_large' }),
    { createTier: 'enterprise' }
  );
});

test('a client licence can never be saved as Practitioner, new row or existing', () => {
  for (const hasExistingRow of [false, true]) {
    const r = resolveLicenceTierForSave({ orgKind: 'client', hasExistingRow, requestedTier: 'practitioner' });
    assert.match(r.error, /cannot hold a Practitioner licence/);
  }
});

test('licensee orgs keep their Practitioner default', () => {
  assert.deepEqual(
    resolveLicenceTierForSave({ orgKind: 'licensee', hasExistingRow: false, requestedTier: undefined }),
    { createTier: 'practitioner' }
  );
});

test('existing rows need no creation and unknown tiers are rejected', () => {
  assert.deepEqual(
    resolveLicenceTierForSave({ orgKind: 'client', hasExistingRow: true, requestedTier: undefined }),
    { createTier: null }
  );
  assert.match(
    resolveLicenceTierForSave({ orgKind: 'licensee', hasExistingRow: true, requestedTier: 'gold' }).error,
    /licenseTier must be one of/
  );
});

import { normaliseLicenceTier } from './LicenseConfig.js';

test('normaliseLicenceTier folds retired Enterprise sizes into enterprise', () => {
  for (const t of ['enterprise_mid', 'enterprise_large', 'enterprise_unlimited']) {
    assert.equal(normaliseLicenceTier(t), 'enterprise');
  }
  assert.equal(normaliseLicenceTier('practitioner'), 'practitioner');
});

import { LICENCE_TYPE_LOCKED_ERROR, portalTierForLicenceTier } from './LicenseConfig.js';

test('licence type cannot be changed once the licence exists', () => {
  assert.deepEqual(
    resolveLicenceTierForSave({ orgKind: 'client', hasExistingRow: true, existingTier: 'guided', requestedTier: 'enterprise' }),
    { error: LICENCE_TYPE_LOCKED_ERROR }
  );
  assert.deepEqual(
    resolveLicenceTierForSave({ orgKind: 'licensee', hasExistingRow: true, existingTier: 'practitioner', requestedTier: 'enterprise' }),
    { error: LICENCE_TYPE_LOCKED_ERROR }
  );
  // Echoing the existing tier (the panel sends the whole form) is fine.
  assert.deepEqual(
    resolveLicenceTierForSave({ orgKind: 'client', hasExistingRow: true, existingTier: 'enterprise', requestedTier: 'enterprise' }),
    { createTier: null }
  );
  assert.deepEqual(
    resolveLicenceTierForSave({ orgKind: 'client', hasExistingRow: true, existingTier: 'enterprise' }),
    { createTier: null }
  );
});

test('portalTierForLicenceTier ties Guided and Enterprise licences to their portal', () => {
  assert.equal(portalTierForLicenceTier('enterprise'), 'enterprise');
  assert.equal(portalTierForLicenceTier('enterprise_large'), 'enterprise');
  assert.equal(portalTierForLicenceTier('guided'), 'standard');
  assert.equal(portalTierForLicenceTier('practitioner'), null);
  assert.equal(portalTierForLicenceTier(null), null);
});
