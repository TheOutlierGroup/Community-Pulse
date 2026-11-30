import { DASHBOARD_MIN_SAMPLE_SIZE } from './pulseDashboardScope.js';

/**
 * Minimum group size for reporting ("results are only reported for groups
 * of N or more"). Normally 5 (DASHBOARD_MIN_SAMPLE_SIZE).
 *
 * Outlier platform admins can turn on a lower minimum of 3 for a small
 * client organisation (organizations.settings.smallOrgMinimum).
 *
 * Every link response records the minimum that respondent was told
 * (pulse_link_responses.promised_min_group_size). A report or dashboard
 * group then uses the strictest promise among its responses, so:
 *   - responses from before this existed (NULL) count as 5;
 *   - signed-in employee responses (no promise recorded) count as 5;
 *   - a stage that started after the switch, where everyone was told 3,
 *     reports at 3;
 *   - a stage already underway keeps telling new respondents 5, and keeps
 *     reporting at 5.
 * A promise can therefore only ever be kept or exceeded, never broken.
 */

export const STANDARD_MINIMUM = DASHBOARD_MIN_SAMPLE_SIZE;
export const SMALL_ORG_MINIMUM = 3;

/** Normalised view of settings.smallOrgMinimum. */
export function normalizeSmallOrgSetting(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const enabledAtMs = Date.parse(String(source.enabledAt || ''));
  return {
    enabled: source.enabled === true,
    enabledAt: source.enabled === true && Number.isFinite(enabledAtMs) ? new Date(enabledAtMs).toISOString() : null,
  };
}

export function smallOrgMinimumEnabled(settings) {
  return normalizeSmallOrgSetting(settings?.smallOrgMinimum).enabled;
}

function promiseForRow(row) {
  if (row?.source_type === 'employee') return STANDARD_MINIMUM;
  const value = Number(row?.promised_min_group_size);
  return Number.isInteger(value) && value >= SMALL_ORG_MINIMUM ? value : STANDARD_MINIMUM;
}

// Only a completed response can appear in a result, so only completed
// responses hold a group to the minimum they were told. An unfinished
// response promised 5 (for example a link opened before the setting was
// turned on) used to hold the whole checkpoint at 5. If that person
// finishes later, the checkpoint moves to 5 from then on, so their promise
// is still kept.
function isCompleted(row) {
  return Boolean(row?.completed_at);
}

/**
 * Minimum group size for a reporting group, given its response rows
 * (completed and in progress; only completed rows count).
 */
export function minimumForStageRows(settings, rows) {
  return minimumDetail(settings, rows).minimum;
}

/**
 * The minimum plus why: how many completed responses were told the
 * standard minimum (each one holds the checkpoint at 5).
 */
export function minimumDetail(settings, rows) {
  if (!smallOrgMinimumEnabled(settings)) return { minimum: STANDARD_MINIMUM, enabled: false, heldByCount: 0 };
  const completed = (Array.isArray(rows) ? rows : []).filter(isCompleted);
  const heldByCount = completed.filter((row) => promiseForRow(row) > SMALL_ORG_MINIMUM).length;
  const minimum = completed.length ? Math.max(SMALL_ORG_MINIMUM, ...completed.map(promiseForRow)) : SMALL_ORG_MINIMUM;
  return { minimum, enabled: true, heldByCount };
}

/**
 * Minimum to tell a respondent opening the survey. `otherRows` are the
 * other responses already in their session (excluding their own). They are
 * told 5 only when a completed response already holds the checkpoint at 5,
 * so the number they see matches what is reported.
 */
export function minimumToPromise(settings, otherRows) {
  if (!smallOrgMinimumEnabled(settings)) return STANDARD_MINIMUM;
  const list = Array.isArray(otherRows) ? otherRows : [];
  return list.some((row) => isCompleted(row) && promiseForRow(row) > SMALL_ORG_MINIMUM)
    ? STANDARD_MINIMUM
    : SMALL_ORG_MINIMUM;
}

/** Admin payload. */
export function smallOrgMinimumPayload(organization) {
  return {
    ...normalizeSmallOrgSetting(organization?.settings?.smallOrgMinimum),
    standardMinimum: STANDARD_MINIMUM,
    smallOrgMinimum: SMALL_ORG_MINIMUM,
  };
}
