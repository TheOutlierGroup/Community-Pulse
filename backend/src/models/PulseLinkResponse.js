import { query } from '../config/database.js';
import { normalizePulseStage } from '../services/pulseStage.js';

export async function getResponse(inviteId, sessionId) {
  const { rows } = await query(
    `SELECT * FROM pulse_link_responses WHERE invite_id = $1 AND session_id = $2`,
    [inviteId, sessionId]
  );
  return rows[0] || null;
}

export async function upsertResponseDraft({
  inviteId,
  sessionId,
  stage = 'pre',
  currentStep,
  step1,
  step2,
  step3,
  step4,
}) {
  const normalizedStage = normalizePulseStage(stage);
  const { rows } = await query(
    `INSERT INTO pulse_link_responses
      (invite_id, session_id, stage, current_step, step1_data, step2_data, step3_data, step4_data, updated_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, NOW())
     ON CONFLICT (invite_id, session_id) DO UPDATE SET
       stage = EXCLUDED.stage,
       current_step = EXCLUDED.current_step,
       step1_data = EXCLUDED.step1_data,
       step2_data = EXCLUDED.step2_data,
       step3_data = EXCLUDED.step3_data,
       step4_data = EXCLUDED.step4_data,
       survey_started_at = COALESCE(pulse_link_responses.survey_started_at, NOW()),
       updated_at = NOW()
     RETURNING *`,
    [
      inviteId,
      sessionId,
      normalizedStage,
      currentStep,
      JSON.stringify(step1 || {}),
      JSON.stringify(step2 || {}),
      JSON.stringify(step3 || {}),
      JSON.stringify(step4 || {}),
    ]
  );
  return rows[0];
}

export async function completeResponse({
  inviteId,
  sessionId,
  stage = 'pre',
  step1,
  step2,
  step3,
  step4,
  contributionStyle,
  wordingVersion = 'current',
}) {
  const normalizedStage = normalizePulseStage(stage);
  const { rows } = await query(
    `UPDATE pulse_link_responses SET
       stage = $3,
       current_step = 5,
       step1_data = $4::jsonb,
       step2_data = $5::jsonb,
       step3_data = $6::jsonb,
       step4_data = $7::jsonb,
       contribution_style = $8,
       wording_version = $9,
       survey_started_at = COALESCE(survey_started_at, NOW()),
       consent_recorded_at = COALESCE(consent_recorded_at, NOW()),
       completed_at = NOW(),
       updated_at = NOW()
     WHERE invite_id = $1 AND session_id = $2
     RETURNING *`,
    [
      inviteId,
      sessionId,
      normalizedStage,
      JSON.stringify(step1 || {}),
      JSON.stringify(step2 || {}),
      JSON.stringify(step3 || {}),
      JSON.stringify(step4 || {}),
      contributionStyle,
      String(wordingVersion || 'current').slice(0, 32),
    ]
  );
  return rows[0] || null;
}

export async function ensureResponseRow(inviteId, sessionId, stage = 'pre') {
  const normalizedStage = normalizePulseStage(stage);
  await query(
    `INSERT INTO pulse_link_responses (invite_id, session_id, stage, link_opened_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (invite_id, session_id) DO UPDATE SET
       stage = EXCLUDED.stage,
       link_opened_at = COALESCE(pulse_link_responses.link_opened_at, NOW())`,
    [inviteId, sessionId, normalizedStage]
  );
}

export async function markSurveyStarted(inviteId, sessionId) {
  const { rows } = await query(
    `UPDATE pulse_link_responses SET
       survey_started_at = COALESCE(survey_started_at, NOW()),
       updated_at = NOW()
     WHERE invite_id = $1 AND session_id = $2
     RETURNING *`,
    [inviteId, sessionId]
  );
  return rows[0] || null;
}

/** Clears draft / in-progress Pulse data when a link is (re)sent so status resets; completed surveys stay. */
export async function deleteIncompleteForInvite(inviteId) {
  await query(`DELETE FROM pulse_link_responses WHERE invite_id = $1 AND completed_at IS NULL`, [
    inviteId,
  ]);
}

// Excluded people (Event mode) are left out unless includeExcluded is set,
// so every dashboard, report and minimum-group check ignores them.
export async function listResponsesForSession(sessionId, { includeExcluded = false } = {}) {
  const { rows } = await query(
    `SELECT plr.*,
            pli.email,
            pli.display_name,
            pli.survey_role,
            pli.manager_invite_id,
            mgr.display_name AS manager_display_name,
            mgr.email AS manager_email
     FROM pulse_link_responses plr
     JOIN pulse_link_invites pli ON pli.id = plr.invite_id
     LEFT JOIN pulse_link_invites mgr
       ON mgr.id = pli.manager_invite_id
      AND mgr.organization_id = pli.organization_id
     WHERE plr.session_id = $1
       ${includeExcluded ? '' : `AND NOT EXISTS (
         SELECT 1 FROM pulse_link_invites xi
          WHERE xi.organization_id = pli.organization_id
            AND lower(xi.email) = lower(pli.email)
            AND xi.excluded_at IS NOT NULL
       )`}`,
    [sessionId]
  );
  return rows;
}

export async function countCompletedForInviteIds(inviteIds) {
  const ids = Array.isArray(inviteIds)
    ? inviteIds
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    : [];
  if (ids.length === 0) return 0;

  const { rows } = await query(
    `SELECT COUNT(DISTINCT invite_id)::int AS n
     FROM pulse_link_responses
     WHERE invite_id = ANY($1::uuid[])
       AND completed_at IS NOT NULL`,
    [ids]
  );
  return rows[0]?.n ?? 0;
}

/**
 * Records the minimum group size this respondent was told on the survey,
 * once: an existing promise is never changed. Returns the stored value.
 */
export async function setPromisedMinGroupSize(inviteId, sessionId, value) {
  const { rows } = await query(
    `UPDATE pulse_link_responses
       SET promised_min_group_size = COALESCE(promised_min_group_size, $3)
     WHERE invite_id = $1 AND session_id = $2
     RETURNING promised_min_group_size`,
    [inviteId, sessionId, value]
  );
  return rows[0]?.promised_min_group_size ?? null;
}
