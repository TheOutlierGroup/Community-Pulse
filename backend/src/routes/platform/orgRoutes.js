import fs from 'fs';
import { normalizeLegacyTemplatePlaceholders } from '../../services/templatePlaceholders.js';
import { randomBytes, randomUUID } from 'crypto';
import bcrypt from 'bcryptjs';
import { requireBodyFields } from '../../middleware/validation.js';
import { extensionForUpload } from '../../middleware/avatarUpload.js';
import { avatarFilePath, orgLogoFilePath } from '../../config/storage.js';
import { ensureOrgLogoLocal, forgetOrgLogo, mirrorOrgLogo } from '../../services/orgLogoStore.js';
import * as Organization from '../../models/Organization.js';
import * as User from '../../models/User.js';
import * as Invite from '../../models/Invite.js';
import * as LicenseConfig from '../../models/LicenseConfig.js';
import { resolveBrandForOrganization } from '../../services/licenseeBrand.js';
import { checkAdminLimit, getPractitionerLicenceUsage } from '../../services/licenceLimits.js';
import * as PasswordResetToken from '../../models/PasswordResetToken.js';
import * as PulseSession from '../../models/PulseSession.js';
import * as PulseLinkInvite from '../../models/PulseLinkInvite.js';
import * as PulseLinkResponse from '../../models/PulseLinkResponse.js';
import * as PlatformUserClientAssignment from '../../models/PlatformUserClientAssignment.js';
import * as EntityFieldHistory from '../../models/EntityFieldHistory.js';
import {
  consumeAssessmentForClient,
  refundAssessmentForLicensee,
  getParentLicenseeForClient,
} from '../../services/assessmentMeter.js';
import * as AssessmentConsumptionEvent from '../../models/AssessmentConsumptionEvent.js';
const { SOURCE_PLATFORM_DURING_CHECKPOINT } = AssessmentConsumptionEvent;
import { runLicenseExpirySweep } from '../../services/licenseExpirySweep.js';
import { prospectSnapshotToCsv } from '../../services/prospectSnapshot.js';
import {
  auditFromRequest,
  AUDIT_ACTIONS,
  listRecentAuditEvents,
  publicAuditEvent,
  diffFields,
} from '../../services/auditLog.js';
import {
  brandUploadLimiter,
  dataExportLimiter,
  expirySweepManualLimiter,
  inviteSendLimiter,
  offboardLimiter,
} from '../../middleware/sensitiveRateLimit.js';
import {
  signToken,
  requirePlatformAdminRole as sharedRequirePlatformAdminRole,
  platformAdminMfaSatisfied,
  mfaFailureBody,
} from '../../middleware/auth.js';
import {
  isResendConfigured,
  getPulseInviteDefaultTemplate,
  getLicenseeWelcomeEmailDefaultTemplate,
  sendPlatformWelcomeEmail,
  EMAIL_BRAND_RHYTHM_ENGINE,
  sendLicenseeWelcomeEmail,
  sendPulseInviteEmail,
  normalizeInviteSubject,
} from '../../services/email.js';
import { sendOrganizationInvite, orgInviteExpiryDate } from '../../services/orgInvite.js';
import { buildGroupBreakdown } from '../../services/groupBreakdown.js';
import {
  minimumDetail,
  minimumForStageRows,
  minimumToPromise,
  smallOrgMinimumEnabled,
  smallOrgMinimumPayload,
  STANDARD_MINIMUM,
} from '../../services/confidentialityMinimum.js';
import {
  brandTheme,
  readableTextColor,
  isEventModeActive,
  adminEventModePayload,
  eventModeInviteBlock,
  validateEventModeInput,
} from '../../services/eventMode.js';
import {
  classifyQuadrant,
  classifySponsorshipChainState,
  DIMENSIONS,
  READINESS_THRESHOLD,
  getSurveyCopyForAudience,
  scoreBandForManagerLoad,
  scoreResponseFromSteps,
  sponsorshipConfigFromOrgSettings,
  sponsorshipLoadBandOrder,
  sponsorshipChainStateOrder,
} from '../../services/pulseEngine.js';
import {
  assertClientOrganizationPlatformForUser,
  assertClientUserInOrg,
  handleOrgLogoPlatformUpload,
  handlePlatformUserCreateUpload,
  normalizeServiceIds,
  publicPulseSessionRow,
  publicStaffUser,
  sendAvatarFileOr404,
  sendOrgLogoFileOr404,
} from './shared.js';
import {
  filterRowsForManagerScope,
  parseManagerIdsFromQuery,
  parseQueryBool,
  DASHBOARD_MIN_SAMPLE_SIZE,
} from '../../services/pulseDashboardScope.js';
import {
  quadrantVerdictSentence,
  buildLikelihoodWhatThisMeansSignal,
  buildQuadrantExplanationSignal,
  normalizeAssessmentStageLabel,
  SCORE_CARD_SIGNAL_PROMPTS,
  buildTopScoreCardSignals,
  buildDimensionFloorAlerts,
  buildSponsorshipSectionSignals,
  buildSponsorshipDecliningAlert,
  buildTeamOutlierAlerts,
  buildThresholdCrossingAlerts,
  calculateLargestRemainderPercentages,
  headlineForVerdict,
  prioritizeAndCapAlerts,
  verdictForScores,
} from '../../services/pulseDashboardMetrics.js';
import { schedulePulseAlertNotifications } from '../../services/pulseAlertNotifications.js';
import { listSessionResponses } from '../../services/pulseDataContract.js';
import { generatePulseSoWhatSummary } from '../../services/pulseSoWhatSummary.js';
import { generatePulseTrendSignals } from '../../services/pulseTrendSignals.js';
import {
  buildPerceptionGapFallbackNarrative,
  buildPerceptionGapFlaggedItems,
  requestPerceptionGapAiNarrative,
  PERCEPTION_GAP_ANALYSIS_MIN_SAMPLES,
} from '../../services/pulsePerceptionGapAnalysis.js';
import {
  normalizeInviteImportRecipients,
  validateInviteImportRows,
} from '../../services/pulseInviteImportValidation.js';
import { collectStaffInvitesNeedingManagerRole } from '../../services/pulseLinkRoleRepair.js';
import {
  internalTimepointToPulseStage,
  normalizePulseStage,
  pulseStageToInternalTimepoint,
} from '../../services/pulseStage.js';
import { createPulseHandoffToken } from '../../security/pulseHandoffToken.js';
import {
  CLIENT_SERVICE_LICENSEE,
  CLIENT_SERVICE_PULSE,
  LICENSEE_DOWNSTREAM_SERVICE_CATALOG,
  LICENSEE_DOWNSTREAM_SERVICE_IDS,
  clientServiceCatalogFromPlatformSettings,
  clientPortalTierFromOrganizationSettings,
  isGuidedRhythmEngineClient,
  normalizeClientServiceCatalog,
  organizationHasService,
  organizationVisibleToBusinessUnits,
} from '../../services/clientServices.js';

function parsePagination(query) {
  const rawLimit = Number.parseInt(String(query?.limit ?? ''), 10);
  const rawOffset = Number.parseInt(String(query?.offset ?? ''), 10);
  return {
    limit: Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 500) : 200,
    offset: Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0,
  };
}

function readPositiveIntEnv(name, fallback) {
  const parsed = Number.parseInt(process.env[name] || '', 10);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return parsed;
}

function runWithDeadline(taskFactory, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ timedOut: true, value: null, error: null });
    }, Math.max(0, timeoutMs));

    Promise.resolve()
      .then(() => taskFactory())
      .then((value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ timedOut: false, value, error: null });
      })
      .catch((error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ timedOut: false, value: null, error });
      });
  });
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function ratio(numerator, denominator) {
  if (!denominator || denominator <= 0) return 0;
  return numerator / denominator;
}

function responseScoresOutOf40(row) {
  const audience = row?.role === 'admin' ? 'manager' : 'staff';
  return scoreResponseFromSteps(
    row?.step1_data,
    row?.step2_data,
    row?.step3_data,
    row?.step4_data,
    audience,
    row?.stage || 'pre'
  );
}

function quadrantLabel(adoption, sponsorship) {
  return classifyQuadrant(adoption, sponsorship).label;
}

function scoreDelta(current, previous) {
  if (current == null || previous == null) return null;
  return round1(current - previous);
}

const NON_COMPARABLE_DIMENSION_IDS = new Set(['1C', '2C']);
const INTRA_DIMENSION_DIVERGENCE_THRESHOLD = 1.5;
const PERCEPTION_GAP_THRESHOLD = 1.5;

function formatScore1(value) {
  if (value == null || Number.isNaN(value)) return '--';
  return Number(value).toFixed(1);
}

function formatPercentInt(value) {
  if (value == null || Number.isNaN(value)) return '0%';
  return `${Math.round(Number(value))}%`;
}


// Scenario A used to read "With 41% in High Risk and 0% overloaded manager
// capacity, early compliance is unlikely…", listing a 0% figure as if it
// were a problem. Only name the risks that are actually present.
// Event mode reads the scores against the threshold instead of quoting
// them out of 40 (plain: true).
function plainScoreOpening(adoptionScore, sponsorshipScore, threshold) {
  const below = (v) => v < threshold;
  const a = below(adoptionScore);
  const sp = below(sponsorshipScore);
  if (a && sp) return 'The change launches with Adoption and Sponsorship both below the acceptable threshold.';
  if (!a && !sp) return 'The change launches with Adoption and Sponsorship both above the acceptable threshold.';
  return a
    ? 'The change launches with Adoption below the acceptable threshold and Sponsorship above it.'
    : 'The change launches with Sponsorship below the acceptable threshold and Adoption above it.';
}

export function doNothingScenarioText({ adoptionScore, sponsorshipScore, highRiskPercent, overloadedPercent, plain = false, threshold = 28 }) {
  const opening = plain
    ? plainScoreOpening(adoptionScore, sponsorshipScore, threshold)
    : `The change launches with Adoption at ${formatScore1(adoptionScore)}/40 and Sponsorship at ${formatScore1(sponsorshipScore)}/40.`;
  const risks = [
    Number(highRiskPercent) > 0 ? `${formatPercentInt(highRiskPercent)} of respondents in High Risk` : null,
    Number(overloadedPercent) > 0 ? `${formatPercentInt(overloadedPercent)} of managers overloaded` : null,
  ].filter(Boolean);
  if (risks.length === 0) {
    return `${opening} No respondents sit in High Risk and no managers are overloaded, but without reinforcement early compliance can still fade before it becomes sustained behaviour change.`;
  }
  return `${opening} With ${risks.join(' and ')}, early compliance is unlikely to convert into sustained behaviour change.`;
}

function buildExecutiveSummaryContent({
  adoptionScore,
  sponsorshipScore,
  sponsorshipDelta,
  threshold,
  optimalPercent,
  highRiskPercent,
  overloadedPercent,
  criticalLoadPercent,
  interventionRequired,
  completedTotal,
}) {
  // N1 (RED-065 class): this always read "has capacity to change, but not
  // yet the conditions to sustain it" whenever intervention was needed,
  // including for a High Risk, Not Cleared organisation. The headline now
  // follows the organisation-level quadrant the verdict uses.
  const orgQuadrant =
    adoptionScore != null && sponsorshipScore != null ? quadrantLabel(adoptionScore, sponsorshipScore) : null;
  const headline = orgQuadrant && orgQuadrant !== 'Optimal'
    ? quadrantVerdictSentence(orgQuadrant)
    : interventionRequired
      ? 'This organisation has the conditions to change, but pressure points need attention to sustain it.'
      : 'This organisation is trending toward sustained change conditions if current sponsorship discipline holds.';
  const subhead = `Only ${formatPercentInt(optimalPercent)} of respondents are currently in Optimal. The remaining ${formatPercentInt(100 - (optimalPercent || 0))} sit across readiness states that require different intervention approaches.`;

  const riskChips = [
    sponsorshipScore != null && sponsorshipScore < threshold ? 'Sponsorship gap' : null,
    overloadedPercent != null && overloadedPercent > 10 ? 'Manager overload' : null,
    sponsorshipDelta != null && sponsorshipDelta < 0 ? 'Declining sponsorship trend' : null,
    criticalLoadPercent >= 35 ? 'Capacity concentration risk' : null,
    optimalPercent < 30 ? 'Low optimal readiness share' : null,
  ].filter(Boolean);

  const kpiBridgeText = sponsorshipDelta != null && sponsorshipDelta < 0
    ? `Response volume is not the risk. Adoption is ${formatScore1(adoptionScore)}/40 while Sponsorship is ${formatScore1(sponsorshipScore)}/40 and declining ${sponsorshipDelta > 0 ? '+' : ''}${formatScore1(sponsorshipDelta)} versus the prior wave — the two signals are now pulling in opposite directions.`
    : `Participation is strong, but launch risk depends on whether sponsorship and manager capacity keep pace with adoption movement through the next wave.`;

  const scenarios = [
    {
      id: 'do-nothing',
      tag: 'Scenario A · No Intervention',
      title: 'What happens if you do nothing',
      textA:
        adoptionScore == null || sponsorshipScore == null
          ? 'The current pattern remains unresolved: readiness risks persist and rollout friction accumulates in the middle of the organisation.'
          : doNothingScenarioText({ adoptionScore, sponsorshipScore, highRiskPercent, overloadedPercent }),
      textAPlain:
        adoptionScore == null || sponsorshipScore == null
          ? null
          : doNothingScenarioText({ adoptionScore, sponsorshipScore, highRiskPercent, overloadedPercent, plain: true, threshold }),
      textB:
        'Momentum stalls in teams already under strain, and the absence of targeted reinforcement makes course-correction slower and more expensive.',
      outcome:
        'Partial, unsustained adoption with high risk of reversion over the next 6-12 months.',
    },
    {
      id: 'traditional-change',
      tag: 'Scenario B · Traditional Change',
      title: 'What happens if you roll out traditional change',
      textA:
        sponsorshipScore != null && sponsorshipScore >= threshold
          ? 'Traditional change mechanics (comms, training, stakeholder plans) can improve consistency, but they do not automatically strengthen day-to-day sponsorship behaviour.'
          : 'Traditional change mechanics (comms, training, stakeholder plans) improve process discipline, but do not directly resolve low sponsorship credibility or manager load pressure.',
      textB:
        'Adoption improves where managers already have capacity; in constrained teams, extra process can add overhead without shifting the underlying conditions that determine whether change sticks.',
      outcome:
        'Uneven adoption, strong in pockets but fragile across the broader system.',
    },
    {
      id: 'experiential-campaign',
      tag: 'Scenario C · Experiential Campaign',
      title: 'What happens if you run an experiential campaign',
      textA:
        'An experiential campaign targets the conditions revealed by the diagnostic: visible sponsorship behaviour, manager enablement, and practical support for teams outside optimal readiness.',
      textB:
        optimalPercent >= 40
          ? 'Because a meaningful base is already in Optimal, targeted reinforcement can convert existing momentum into durable adoption across more teams.'
          : 'Because most respondents are outside Optimal, targeted interventions by readiness state can lift adoption while reducing sponsorship and load friction.',
      outcome:
        'Sustained, measurable adoption with stronger odds of retention after rollout.',
    },
  ];

  return {
    headline,
    subhead,
    riskChips,
    kpiBridgeText,
    scenarios,
    basedOnResponsesText: `Based on ${completedTotal || 0} responses · Threshold ${threshold}/40`,
  };
}

function chainSeverityRank(chainState) {
  if (chainState === 'Sponsorship Failed at Both Levels') return 4;
  if (chainState === 'Managers Resilient, Under-Supported') return 3;
  if (chainState === 'Breaking at Manager Level') return 2;
  return 1;
}

function loadSeverityRank(loadBand) {
  if (loadBand === 'Overloaded') return 4;
  if (loadBand === 'At Capacity') return 3;
  if (loadBand === 'Stretched') return 2;
  return 1;
}

export const UNASSIGNED_TEAM_LABEL = 'Unassigned';

function teamNameFromGroupValues(groupValues, fallbackName = UNASSIGNED_TEAM_LABEL) {
  const normalized = Array.isArray(groupValues)
    ? groupValues.map((value) => String(value || '').trim()).filter(Boolean)
    : [];
  if (normalized.length > 0) return normalized[normalized.length - 1];
  return fallbackName;
}

function pulseSessionTimepointKind(session) {
  const purpose = String(session?.session_purpose || '')
    .trim()
    .toLowerCase();
  if (purpose === 'pre_project') return 'pre';
  if (purpose === 'completed_project') return 'completed';
  if (purpose === 'link_invite') return null;
  return 'during';
}

function pulseSessionDateKey(session) {
  const createdAt = session?.created_at;
  if (!createdAt) return '';
  const dt = new Date(createdAt);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toISOString().slice(0, 10);
}

function parsePulseDashboardTimepoint(value) {
  if (value == null || value === '') return null;
  const canonical = normalizePulseStage(value, null);
  if (!canonical) return null;
  return pulseStageToInternalTimepoint(canonical);
}

function parsePulseInviteTimepoint(value) {
  return normalizePulseStage(value);
}

function parsePulseInviteDuringSessionId(value) {
  const raw = String(value || '').trim();
  return raw || null;
}

function validatePulseInviteDuringSession(timepointPhase, duringSessionId) {
  if (timepointPhase !== 'mid') return null;
  if (duringSessionId) return null;
  return 'duringSessionId is required when timepoint is during';
}

function normalizeManagerReference(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

async function upsertPulseInviteRecipients({
  organizationId,
  timepointPhase,
  duringSessionId,
  recipients,
  allowUnassignedStaff,
  expectedGroupLevelLabels,
}) {
  const existingInvites = await PulseLinkInvite.listInviteRowsForOrg(organizationId, {
    timepointPhase,
    duringSessionId,
  });
  const invitesById = new Map(existingInvites.map((row) => [row.id, row]));
  const existingManagerRefs = existingInvites
    .filter((row) => row.survey_role === 'manager')
    .map((row) => row.email);
  const normalizedRows = normalizeInviteImportRecipients(recipients);
  const prevalidation = validateInviteImportRows(normalizedRows, invitesById, {
    allowStaffWithoutManagerRef: allowUnassignedStaff,
    expectedGroupLevels: expectedGroupLevelLabels.length,
    existingManagerRefs,
  });
  const errors = [...prevalidation.errors];
  const invalidIndices = new Set(prevalidation.invalidIndices);

  const upsertedRows = [];
  for (const row of normalizedRows) {
    if (invalidIndices.has(row.index)) continue;
    const { row: upsertedRow, error } = await PulseLinkInvite.upsertInviteRow({
      organizationId,
      timepointPhase,
      duringSessionId,
      displayName: row.displayName,
      email: row.email,
      surveyRole: row.surveyRole,
      managerInviteId: null,
      groupLevelValues: row.groupValues,
    });
    if (error || !upsertedRow) {
      errors.push({ index: row.index, email: row.email, error: error || 'invalid' });
      invalidIndices.add(row.index);
      continue;
    }
    upsertedRows.push({ source: row, invite: upsertedRow });
    invitesById.set(upsertedRow.id, upsertedRow);
  }

  const managerRefToInviteId = new Map();
  for (const row of existingInvites) {
    if (row.survey_role !== 'manager') continue;
    const normalizedRef = normalizeManagerReference(row.email);
    if (!normalizedRef) continue;
    managerRefToInviteId.set(normalizedRef, row.id);
  }
  for (const item of upsertedRows) {
    if (item.source.surveyRole === 'manager') {
      const normalizedRef = normalizeManagerReference(item.source.email);
      if (normalizedRef) managerRefToInviteId.set(normalizedRef, item.invite.id);
    }
  }

  for (const item of upsertedRows) {
    const { source, invite } = item;
    if (source.surveyRole !== 'staff' && source.surveyRole !== 'manager') {
      await PulseLinkInvite.updateManagerInviteId(invite.id, organizationId, null, {
        timepointPhase,
        duringSessionId,
      });
      continue;
    }
    let resolvedManagerId = null;
    if (source.managerInviteId) {
      resolvedManagerId = source.managerInviteId;
    } else if (source.managerRef) {
      const normalizedRef = normalizeManagerReference(source.managerRef);
      resolvedManagerId = normalizedRef ? (managerRefToInviteId.get(normalizedRef) || null) : null;
    }
    if (!resolvedManagerId) {
      if (source.surveyRole === 'staff' && allowUnassignedStaff) {
        await PulseLinkInvite.updateManagerInviteId(invite.id, organizationId, null, {
          timepointPhase,
          duringSessionId,
        });
        continue;
      }
      if (source.surveyRole === 'manager' && !source.managerRef) {
        await PulseLinkInvite.updateManagerInviteId(invite.id, organizationId, null, {
          timepointPhase,
          duringSessionId,
        });
        continue;
      }
      errors.push({
        index: source.index,
        email: source.email,
        error: 'manager_not_found',
      });
      continue;
    }
    if (resolvedManagerId === invite.id) {
      if (source.surveyRole === 'manager') {
        await PulseLinkInvite.updateManagerInviteId(invite.id, organizationId, null, {
          timepointPhase,
          duringSessionId,
        });
        continue;
      }
      errors.push({
        index: source.index,
        email: source.email,
        error: 'self_manager_not_allowed',
      });
      continue;
    }
    const resolvedManagerRow = invitesById.get(resolvedManagerId)
      || (await PulseLinkInvite.getInviteInOrg(resolvedManagerId, organizationId, {
        timepointPhase,
        duringSessionId,
      }));
    if (!resolvedManagerRow || resolvedManagerRow.survey_role !== 'manager') {
      errors.push({
        index: source.index,
        email: source.email,
        error: 'invalid_manager_invite',
      });
      continue;
    }
    const updated = await PulseLinkInvite.updateManagerInviteId(invite.id, organizationId, resolvedManagerId, {
      timepointPhase,
      duringSessionId,
    });
    if (!updated) {
      errors.push({
        index: source.index,
        email: source.email,
        error: 'manager_assignment_failed',
      });
    }
  }

  return {
    upsertedRows,
    upserted: upsertedRows.length,
    errorCount: errors.length,
    errors: errors.slice(0, 50),
  };
}

/**
 * Carries Pre's current recipient roster forward automatically, so admins
 * don't have to re-enter the same people at every checkpoint. Runs the same
 * upsert path the manual "Copy from Pre" button already uses. Opt-in via
 * organizations.settings.pulseCarryForwardRecipients === true (Settings
 * toggle, defaults off). Best-effort — a copy failure never blocks
 * checkpoint creation.
 */
async function copyPulseRecipientsBetweenStages(org, sourcePhase, sourceDuringSessionId, targetPhase, targetDuringSessionId) {
  const expectedGroupLevelLabels = normalizedGroupLevelLabelsFromSettings(org.settings);
  {
    const sourceInvites = await PulseLinkInvite.listInviteRowsForOrg(org.id, {
      timepointPhase: sourcePhase,
      duringSessionId: sourceDuringSessionId,
    });
    if (sourceInvites.length === 0) return;
    const recipients = sourceInvites.map((row) => {
      const fallbackName = String(row?.email || '').split('@')[0].trim();
      const recipient = {
        name: String(row?.display_name || '').trim() || fallbackName || 'Recipient',
        email: String(row?.email || '').trim().toLowerCase(),
        role: row?.survey_role === 'manager' ? 'manager' : 'staff',
      };
      if (recipient.role === 'manager') {
        recipient.managerId = recipient.email;
      } else if (row?.manager_email) {
        recipient.managerId = String(row.manager_email).trim().toLowerCase();
      }
      if (
        expectedGroupLevelLabels.length > 0
        && Array.isArray(row?.group_level_values)
        && row.group_level_values.length > 0
      ) {
        recipient.groupValues = row.group_level_values;
      }
      return recipient;
    });
    await upsertPulseInviteRecipients({
      organizationId: org.id,
      timepointPhase: targetPhase,
      duringSessionId: targetDuringSessionId,
      recipients,
      allowUnassignedStaff: true,
      expectedGroupLevelLabels,
    });
  }
}

/**
 * Opening Post is Post's own "creation" moment: with carry-forward on, an
 * empty Post roster is seeded from Pre then, as the setting describes.
 * Previously Post was only seeded when a During checkpoint was created, so
 * a client going straight from Pre to Post got an empty list.
 */
async function autoCarryForwardRecipientsToPost(org) {
  if (org?.settings?.pulseCarryForwardRecipients !== true) return;
  try {
    const postInvites = await PulseLinkInvite.listInviteRowsForOrg(org.id, { timepointPhase: 'post' });
    if (postInvites.length === 0) await copyPulseRecipientsBetweenStages(org, 'pre', null, 'post', null);
  } catch (error) {
    console.error('Auto carry-forward of pulse recipients to Post failed:', error);
  }
}

async function autoCarryForwardRecipientsForDuringCheckpoint(org, duringSessionId) {
  if (org?.settings?.pulseCarryForwardRecipients !== true) return;
  const copyFrom = (sourcePhase, sourceDuringSessionId, targetPhase, targetDuringSessionId) =>
    copyPulseRecipientsBetweenStages(org, sourcePhase, sourceDuringSessionId, targetPhase, targetDuringSessionId);

  try {
    // Seed the new During checkpoint from Pre's current roster.
    await copyFrom('pre', null, 'mid', duringSessionId);

    // Post has no creation event of its own to hook (it's a bootstrap
    // singleton created before Pre has any recipients), so opportunistically
    // prime it here too, but only if nobody's been added there yet — this
    // shouldn't clobber a roster an admin already built up manually.
    const postInvites = await PulseLinkInvite.listInviteRowsForOrg(org.id, { timepointPhase: 'post' });
    if (postInvites.length === 0) {
      await copyFrom('pre', null, 'post', null);
    }
  } catch (error) {
    console.error('Auto carry-forward of pulse recipients failed:', error);
  }
}

const DEFAULT_PULSE_SESSION_PURPOSES = ['pre_project', 'during_project', 'completed_project'];

/**
 * Post is a bootstrap singleton session, so unlike During (which only exists
 * once an admin creates a checkpoint) it has no creation event of its own.
 * Admins now open it explicitly from Rhythm Engine Configurations, which
 * stamps settings.pulsePostTriggeredAt. Until then the Post stage is locked:
 * greyed out in the Point in Time selector, and the invite import/send
 * routes refuse it.
 *
 * Clients that were already running Post before this gate existed have no
 * stamp, so any Post invite whose link has already been sent also counts as
 * triggered. Unsent rows don't count: carry-forward can seed Post's roster
 * on During creation without anyone having opened Post.
 */
async function isPostTimepointTriggered(org) {
  if (!org) return false;
  if (org.settings?.pulsePostTriggeredAt) return true;
  const postInvites = await PulseLinkInvite.listInviteRowsForOrg(org.id, { timepointPhase: 'post' });
  return postInvites.some((row) => Boolean(row?.last_invited_at));
}

const POST_TIMEPOINT_LOCKED_ERROR =
  'The Post assessment has not been opened yet. Open it from Rhythm Engine Configurations first.';

async function postTimepointLockedError(org, timepointPhase) {
  if (timepointPhase !== 'post') return null;
  return (await isPostTimepointTriggered(org)) ? null : POST_TIMEPOINT_LOCKED_ERROR;
}
const DEFAULT_PULSE_SESSION_AUDIENCES = ['staff', 'manager'];

// Respondent links only ever resolve for kind === 'client' orgs (see
// requirePulseLink in pulseLink.js), so every admin-side route that creates
// or manages Rhythm Engine sessions/checkpoints/invites must reject a
// licensee target with a clear reason instead of letting it silently
// produce sessions/invites nobody can ever open.
function pulseNotAvailableError(org) {
  if (org.kind !== 'client') {
    return 'Rhythm Engine is only available on client organisations, not on a licensee directly. Create a downstream client for this licensee and use it there.';
  }
  if (!organizationHasService(org.settings, CLIENT_SERVICE_PULSE)) {
    return 'Rhythm Engine is not enabled for this client';
  }
  return null;
}

async function ensureDefaultPulseSessionsForOrg(organizationId) {
  // Rhythm Engine respondent links only ever resolve for kind === 'client'
  // orgs (see requirePulseLink in pulseLink.js) — licensees provision
  // downstream clients to actually run surveys, they never run their own.
  // Guard here (the single chokepoint every call site funnels through, incl.
  // the lazy-init on GET /pulse-sessions) so a licensee can never end up
  // with sessions/invites that respondents can never open.
  const org = await Organization.getOrganization(organizationId);
  if (!org || org.kind !== 'client') return [];
  const existing = await PulseSession.listSessionsForOrg(organizationId);
  const existingPurposes = new Set(
    existing.map((s) => `${s.session_purpose}:${s.audience || 'staff'}`)
  );
  const created = [];
  for (const purpose of DEFAULT_PULSE_SESSION_PURPOSES) {
    for (const audience of DEFAULT_PULSE_SESSION_AUDIENCES) {
      if (existingPurposes.has(`${purpose}:${audience}`)) continue;
      const name =
        purpose === 'pre_project'
          ? 'Pre'
          : purpose === 'during_project'
            ? 'During'
            : 'Post';
      const initialStatus = purpose === 'pre_project' ? 'active' : 'draft';
      try {
        const session = await PulseSession.createSession(
          organizationId,
          name,
          initialStatus,
          audience,
          purpose
        );
        created.push(session);
      } catch (error) {
        // Concurrent lazy init or an existing active session can trigger
        // unique violations; treat this initializer as best-effort/idempotent.
        if (error?.code !== '23505') throw error;
      }
    }
  }
  return created;
}

function createDuringPulseCheckpointName(now = new Date()) {
  return `During checkpoint · ${now.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })}`;
}

async function createFreshActiveDuringSession(organizationId, name, audience) {
  const current = await PulseSession.getActiveSessionForOrg(organizationId, audience);
  if (current) {
    await PulseSession.updateSessionStatus(current.id, organizationId, 'closed');
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await PulseSession.createSession(organizationId, name, 'active', audience, 'during_project');
    } catch (error) {
      // Another concurrent request may have created the active session first.
      if (error?.code !== '23505') throw error;
      const concurrent = await PulseSession.getActiveSessionForOrg(organizationId, audience);
      if (concurrent) return concurrent;
      if (attempt === 1) throw error;
    }
  }
  throw new Error('Could not create active during-project session');
}

function pairedDuringSessionsForSelection(sessions, selectedSessionId) {
  const selectedId = String(selectedSessionId || '').trim();
  if (!selectedId) return [];
  const duringSessions = (Array.isArray(sessions) ? sessions : []).filter(
    (session) => String(session?.session_purpose || '').trim().toLowerCase() === 'during_project'
  );
  const selected = duringSessions.find((session) => String(session?.id) === selectedId);
  if (!selected) return [];

  const selectedAudience = String(selected?.audience || 'staff').trim().toLowerCase() === 'manager' ? 'manager' : 'staff';
  const targetAudience = selectedAudience === 'manager' ? 'staff' : 'manager';
  const selectedCreatedAt = new Date(selected?.created_at || 0).getTime();

  const pickClosest = (rows) => rows
    .map((session) => {
      const createdAt = new Date(session?.created_at || 0).getTime();
      const distance = Number.isFinite(createdAt) && Number.isFinite(selectedCreatedAt)
        ? Math.abs(createdAt - selectedCreatedAt)
        : Number.MAX_SAFE_INTEGER;
      return { session, distance };
    })
    .sort((a, b) => a.distance - b.distance)[0]?.session || null;

  const sameNameRows = duringSessions.filter(
    (session) =>
      String(session?.audience || '').trim().toLowerCase() === targetAudience
      && String(session?.name || '').trim() === String(selected?.name || '').trim()
  );
  const targetRows = sameNameRows.length > 0
    ? sameNameRows
    : duringSessions.filter((session) => String(session?.audience || '').trim().toLowerCase() === targetAudience);
  const pair = targetRows.length > 0 ? pickClosest(targetRows) : null;

  return pair ? [selected, pair] : [selected];
}

async function listMergedResponsesForSession(sessionId, stage = null) {
  const { rows } = await listSessionResponses(sessionId, { stage });
  return rows;
}

function firstFrontendOrigin() {
  return String(process.env.FRONTEND_ORIGIN || '').split(',')[0].trim();
}

function resolveCrmAppBaseUrl() {
  const raw = process.env.CRM_APP_URL || process.env.APP_URL || firstFrontendOrigin();
  return raw ? raw.replace(/\/$/, '') : '';
}

function resolvePublicAppBaseUrl() {
  const raw = process.env.PULSE_APP_URL || process.env.APP_URL || firstFrontendOrigin();
  return raw ? raw.replace(/\/$/, '') : '';
}

function resolvePulseAppBaseUrl() {
  const raw = process.env.PULSE_APP_URL || resolvePublicAppBaseUrl();
  return raw ? raw.replace(/\/$/, '') : '';
}

/**
 * Who may create a client organisation, as a pure predicate.
 *
 * Platform tier is included because promoting a won prospect goes through
 * the create-client route — a Platform-tier user who owns the opportunity
 * could otherwise work it all the way to Won and hit "Admin only" at the
 * last step. Licensee-org callers are unchanged at admin-only, and the two
 * commercial escalations the route can also perform (provisioning a
 * Practitioner tenant, attaching an Enterprise licence) stay admin-only and
 * are checked separately against the request body.
 */
export function canCreateClientOrganization(requesterOrgKind, role) {
  if (requesterOrgKind === 'platform') return role === 'admin' || role === 'platform';
  return role === 'admin';
}

const CLIENT_FIRST_ADMIN_WELCOME_RESET_MS = 7 * 24 * 60 * 60 * 1000;
const CLIENT_STATUSES = new Set([
  'client-current',
  'client-previous',
  'prospect-warm',
  'prospect-cold',
  'prospect-lost',
  'prospect-new',
  'prospect-active-campaign',
  'do-not-call-contact-blocked',
]);
const RELATIONSHIP_STATUSES = new Set(['warm', 'cold', 'lost', 'new']);
const CLIENT_STATUS_LEGACY_MAP = new Map([
  ['lead', 'prospect-new'],
  ['active', 'client-current'],
  ['inactive', 'client-previous'],
  ['closed', 'do-not-call-contact-blocked'],
]);
const PULSE_INVITE_TEMPLATE_AUDIENCES = new Set(['staff', 'manager']);
const PULSE_INVITE_TEMPLATE_TIMEPOINTS = new Set(['pre', 'mid', 'post']);
const PULSE_INVITE_TEMPLATE_MAX_SUBJECT_LENGTH = 200;
const PULSE_INVITE_TEMPLATE_MAX_BODY_LENGTH = 20000;
const PULSE_INVITE_TEMPLATE_PLACEHOLDERS = ['{{name}}', '{{link}}', '{{dueDate}}', '{{clientname}}'];
const PULSE_SURVEY_START_TEMPLATE_MAX_TEXT_LENGTH = 4000;
const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

function normalizeDateOnly(value) {
  if (value == null || value === '') return null;
  const raw = String(value).trim();
  if (!ISO_DATE_ONLY_RE.test(raw)) return null;
  const parsed = new Date(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return null;
  return raw;
}

function stripHtmlToText(html) {
  return String(html || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function surveyStartBodyHtmlFromRequest(body = {}) {
  const rawBodyHtml = String(body?.bodyHtml || '').trim();
  if (rawBodyHtml) return rawBodyHtml;
  const intro = String(body?.intro || '').trim();
  const context = String(body?.context || '').trim();
  if (!intro) return '';
  return `<p>${intro}</p>${context ? `<p>${context}</p>` : ''}`;
}

function normalizePulseInviteTemplateTimepointKey(timepointPhase) {
  const raw = String(timepointPhase || '')
    .trim()
    .toLowerCase();
  if (raw === 'mid' || raw === 'during') return 'mid';
  if (raw === 'post' || raw === 'completed') return 'post';
  return 'pre';
}

function pulseInviteScopeKey(timepointPhase, duringSessionId) {
  const normalized = normalizePulseInviteTemplateTimepointKey(timepointPhase);
  if (normalized === 'pre') return 'pre';
  if (normalized === 'post') return 'post';
  if (normalized !== 'mid') return null;
  const sessionId = String(duringSessionId || '').trim();
  if (!sessionId) return null;
  return `session:${sessionId}`;
}

function pulseInviteDueDatesFromSettings(settings) {
  const raw = settings?.pulseInviteDueDates;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const normalized = normalizeDateOnly(value);
    if (normalized) out[key] = normalized;
  }
  return out;
}

// Returns null when this org hasn't explicitly set a due date for this
// scope -- callers that display/edit the value (the Users page's due-date
// field) need that distinction preserved, so the default used when
// actually sending an invite email lives in sendPulseInviteEmail instead
// (see D-020's comment there), not here.
function pulseInviteDueDateForScope(settings, timepointPhase, duringSessionId) {
  const scopeKey = pulseInviteScopeKey(timepointPhase, duringSessionId);
  if (!scopeKey) return null;
  const dueDates = pulseInviteDueDatesFromSettings(settings);
  return dueDates[scopeKey] || null;
}

function pulseInviteTemplateBucketByTimepoint(settingsValue, timepointPhase) {
  const normalizedTimepoint = normalizePulseInviteTemplateTimepointKey(timepointPhase);
  const templates = settingsValue && typeof settingsValue === 'object' && !Array.isArray(settingsValue)
    ? settingsValue
    : {};
  const scopedKeys = [...Array.from(PULSE_INVITE_TEMPLATE_TIMEPOINTS), 'during', 'completed'];
  const hasScopedTimepoints = scopedKeys.some((key) => {
    const value = templates[key];
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
  });
  if (hasScopedTimepoints) {
    const legacyKey = normalizedTimepoint === 'mid' ? 'during' : normalizedTimepoint === 'post' ? 'completed' : null;
    const scoped = templates[normalizedTimepoint]
      || (legacyKey ? templates[legacyKey] : null);
    return scoped && typeof scoped === 'object' && !Array.isArray(scoped) ? scoped : {};
  }
  return templates;
}

function pulseSurveyStartFallbackTemplate(audience, timepointPhase = 'pre') {
  const role = audience === 'manager' ? 'manager' : 'staff';
  const stage = internalTimepointToPulseStage(normalizePulseInviteTemplateTimepointKey(timepointPhase));
  const defaultCopy = getSurveyCopyForAudience(role, stage);
  const intro = String(defaultCopy?.intro || '').trim();
  const context = role === 'manager'
    ? 'Your perspective as a manager helps leaders see what’s working and what might need attention.'
    : 'Your answers help leaders understand what’s working and what might need attention.';
  const bodyHtml = `<p>${intro || 'You’ve been invited to share a short, honest view of how work feels day to day. Most people finish in about five to ten minutes.'}</p><p>${context}</p>`;
  return {
    bodyHtml,
  };
}

function pulseSurveyStartDefaultTemplateFromSettings(settings, audience, timepointPhase = 'pre') {
  const role = audience === 'manager' ? 'manager' : 'staff';
  const fallback = pulseSurveyStartFallbackTemplate(role, timepointPhase);
  const defaults = pulseInviteTemplateBucketByTimepoint(
    settings?.pulseInviteDefaultSurveyStartTemplates,
    timepointPhase
  );
  const raw = defaults && typeof defaults === 'object' ? defaults[role] : null;
  if (!raw || typeof raw !== 'object') return fallback;
  const bodyHtml = typeof raw.bodyHtml === 'string' ? raw.bodyHtml.trim() : '';
  const intro = typeof raw.intro === 'string' ? raw.intro.trim() : '';
  const context = typeof raw.context === 'string' ? raw.context.trim() : '';
  return {
    bodyHtml: bodyHtml || (intro ? `<p>${intro}</p>${context ? `<p>${context}</p>` : ''}` : fallback.bodyHtml),
  };
}

function pulseSurveyStartTemplateFromSettings(settings, audience, platformSettings = null, timepointPhase = 'pre') {
  const role = audience === 'manager' ? 'manager' : 'staff';
  const fallback = pulseSurveyStartDefaultTemplateFromSettings(platformSettings, role, timepointPhase);
  const templates = pulseInviteTemplateBucketByTimepoint(settings?.pulseInviteSurveyStartTemplates, timepointPhase);
  const raw = templates && typeof templates === 'object' ? templates[role] : null;
  if (!raw || typeof raw !== 'object') return fallback;
  const bodyHtml = typeof raw.bodyHtml === 'string' ? raw.bodyHtml.trim() : '';
  const intro = typeof raw.intro === 'string' ? raw.intro.trim() : '';
  const context = typeof raw.context === 'string' ? raw.context.trim() : '';
  return {
    bodyHtml: bodyHtml || (intro ? `<p>${intro}</p>${context ? `<p>${context}</p>` : ''}` : fallback.bodyHtml),
  };
}

function pulseSurveyStartTemplatesPayload(org, platformSettings = null, timepointPhase = 'pre') {
  return {
    staff: pulseSurveyStartTemplateFromSettings(
      org?.settings,
      'staff',
      platformSettings,
      timepointPhase
    ),
    manager: pulseSurveyStartTemplateFromSettings(
      org?.settings,
      'manager',
      platformSettings,
      timepointPhase
    ),
  };
}

function pulseSurveyStartDefaultTemplatesPayload(platformOrg, timepointPhase = 'pre') {
  return {
    staff: pulseSurveyStartDefaultTemplateFromSettings(platformOrg?.settings, 'staff', timepointPhase),
    manager: pulseSurveyStartDefaultTemplateFromSettings(platformOrg?.settings, 'manager', timepointPhase),
  };
}

// RED-069: the platform-wide default invite templates used to be generated
// with the platform organisation's own name where the client's name
// belongs ("Rhythm Engine questionnaire — Outlier"). Once a platform admin
// saved them, every client inheriting the defaults sent that subject and
// body. Rebinding the baked-in platform name to {{clientName}} fixes the
// stored copies without a data migration; a fresh save from the editor
// then stores the token itself.
function escapeRegExpLiteral(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escapeHtmlLiteral(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function rebindPlatformNameToClientToken(template, platformName) {
  const name = String(platformName || '').trim();
  if (!template) return template;
  // E5: saved templates (including the platform-wide defaults every new
  // client inherits) were written with "questionnaire — Client". The dash
  // separator becomes ": " wherever a template is read, so the editor shows
  // the fixed subject and the next save stores it.
  if (!name) {
    return {
      ...template,
      subject: normalizeInviteSubject(normalizeLegacyTemplatePlaceholders(template.subject)),
      bodyHtml: normalizeLegacyTemplatePlaceholders(template.bodyHtml),
    };
  }
  const plainName = escapeRegExpLiteral(name);
  const htmlName = escapeRegExpLiteral(escapeHtmlLiteral(name));
  return {
    ...template,
    subject: normalizeInviteSubject(
      normalizeLegacyTemplatePlaceholders(template.subject).replace(
        new RegExp(`(\\s[—–-]\\s*)${plainName}\\s*$`),
        '$1{{clientName}}'
      )
    ),
    bodyHtml: normalizeLegacyTemplatePlaceholders(template.bodyHtml).replace(
      new RegExp(`<strong>\\s*(?:${htmlName}|${plainName})\\s*</strong>`, 'g'),
      '<strong>{{clientName}}</strong>'
    ),
  };
}

function pulseInviteDefaultTemplateFromSettings(
  settings,
  audience,
  organizationName,
  timepointPhase = 'pre',
  platformName = null
) {
  const role = audience === 'manager' ? 'manager' : 'staff';
  const fallback = getPulseInviteDefaultTemplate(role, organizationName);
  const defaults = pulseInviteTemplateBucketByTimepoint(settings?.pulseInviteDefaultEmailTemplates, timepointPhase);
  const raw = defaults && typeof defaults === 'object' ? defaults[role] : null;
  if (!raw || typeof raw !== 'object') return fallback;
  const subject = typeof raw.subject === 'string' ? raw.subject.trim() : '';
  const bodyHtml = typeof raw.bodyHtml === 'string' ? raw.bodyHtml.trim() : '';
  return rebindPlatformNameToClientToken(
    {
      subject: subject || fallback.subject,
      bodyHtml: bodyHtml || fallback.bodyHtml,
    },
    platformName
  );
}

function pulseInviteTemplateFromSettings(
  settings,
  audience,
  organizationName,
  platformSettings = null,
  timepointPhase = 'pre',
  platformName = null
) {
  const role = audience === 'manager' ? 'manager' : 'staff';
  const fallback = pulseInviteDefaultTemplateFromSettings(
    platformSettings,
    role,
    organizationName,
    timepointPhase,
    platformName
  );
  const templates = pulseInviteTemplateBucketByTimepoint(settings?.pulseInviteEmailTemplates, timepointPhase);
  const raw = templates && typeof templates === 'object' ? templates[role] : null;
  if (!raw || typeof raw !== 'object') return fallback;
  const subject = typeof raw.subject === 'string' ? raw.subject.trim() : '';
  const bodyHtml = typeof raw.bodyHtml === 'string' ? raw.bodyHtml.trim() : '';
  // RED-066/069: a client's own saved copy may be a snapshot of the old
  // platform defaults, so it gets the same clean-up.
  return rebindPlatformNameToClientToken(
    {
      subject: subject || fallback.subject,
      bodyHtml: bodyHtml || fallback.bodyHtml,
    },
    platformName
  );
}

function pulseInviteTemplatesPayload(org, platformSettings = null, timepointPhase = 'pre', platformName = null) {
  return {
    staff: pulseInviteTemplateFromSettings(org?.settings, 'staff', org?.name, platformSettings, timepointPhase, platformName),
    manager: pulseInviteTemplateFromSettings(org?.settings, 'manager', org?.name, platformSettings, timepointPhase, platformName),
  };
}

// RED-069: these are the defaults every client inherits, so the client's
// name stays a {{clientName}} token here, never the platform's own name.
function pulseInviteDefaultTemplatesPayload(platformOrg, timepointPhase = 'pre') {
  return {
    staff: pulseInviteDefaultTemplateFromSettings(
      platformOrg?.settings,
      'staff',
      '{{clientName}}',
      timepointPhase,
      platformOrg?.name
    ),
    manager: pulseInviteDefaultTemplateFromSettings(
      platformOrg?.settings,
      'manager',
      '{{clientName}}',
      timepointPhase,
      platformOrg?.name
    ),
  };
}

const LICENSEE_WELCOME_TEMPLATE_MAX_SUBJECT_LENGTH = 200;
const LICENSEE_WELCOME_TEMPLATE_MAX_BODY_LENGTH = 20000;
const LICENSEE_WELCOME_TEMPLATE_PLACEHOLDERS = [
  'name',
  'licenseeName',
  'loginLink',
  'setPasswordLink',
  'tokenDays',
];

/**
 * Merge the saved per-platform licensee welcome template (if any) with the
 * default. Always returns both fields so the editor can render them.
 */
function licenseeWelcomeEmailTemplateFromSettings(settings) {
  const fallback = getLicenseeWelcomeEmailDefaultTemplate();
  const saved =
    settings?.licenseeWelcomeEmailTemplate
    && typeof settings.licenseeWelcomeEmailTemplate === 'object'
    && !Array.isArray(settings.licenseeWelcomeEmailTemplate)
      ? settings.licenseeWelcomeEmailTemplate
      : {};
  const subject = String(saved.subject || '').trim();
  const bodyHtml = String(saved.bodyHtml || '').trim();
  return {
    subject: subject || fallback.subject,
    bodyHtml: bodyHtml || fallback.bodyHtml,
    isCustomized: Boolean(subject || bodyHtml),
    updatedAt: saved.updatedAt || null,
    updatedByUserId: saved.updatedByUserId || null,
  };
}

function parseMultipartBool(v) {
  if (v === true || v === 'true' || v === '1') return true;
  if (v === false || v === 'false' || v === '0') return false;
  return false;
}

// Parse a multipart `clientServiceIds` field which can arrive as repeated
// form values (string[]), a single string, or a JSON-encoded array.
function parseMultipartServiceIds(raw) {
  if (raw == null) return null;
  if (Array.isArray(raw)) return raw.map((id) => String(id || '').trim()).filter(Boolean);
  const value = String(raw).trim();
  if (!value) return [];
  if (value.startsWith('[')) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) {
        return parsed.map((id) => String(id || '').trim()).filter(Boolean);
      }
    } catch {
      // fall through to comma fallback
    }
  }
  return value
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}

function parseTruthyQueryBool(v) {
  if (v == null) return false;
  const normalized = String(v).trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

function normalizeClientStatus(value) {
  const raw = String(value || '')
    .trim()
    .toLowerCase();
  const status = CLIENT_STATUS_LEGACY_MAP.get(raw) || raw;
  if (!CLIENT_STATUSES.has(status)) return null;
  return status;
}

function normalizeRelationshipStatus(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!RELATIONSHIP_STATUSES.has(raw)) return null;
  return raw;
}

function csvEscape(value) {
  const source = String(value ?? '');
  if (!/[",\n]/.test(source)) return source;
  return `"${source.replace(/"/g, '""')}"`;
}

function actorDisplayLabel(user) {
  if (!user) return null;
  const name = [user.first_name, user.last_name].map((part) => String(part || '').trim()).filter(Boolean).join(' ');
  return name || user.email || null;
}

function buildClientUserImportTemplateCsv(groupLevelLabels) {
  // Only columns the importer actually reads (see parseRecipientCsv in
  // frontend/src/utils/pulseInviteCsv.js), plus one per business level.
  // Employment type, birth year, length of service and work location used
  // to be here too, but nothing ever read or stored them, so asking clients
  // to fill them in (birth year especially) collected personal data for no
  // purpose. Templates downloaded earlier still import: unknown columns
  // are ignored.
  const fixedHeaders = [
    'employee full name',
    'email address',
    'Manager (Yes/No)',
    'Manager Email',
  ];
  const dynamicHeaders = (Array.isArray(groupLevelLabels) ? groupLevelLabels : [])
    .map((label) => String(label ?? '').trim())
    .filter(Boolean);
  const headerLine = [...fixedHeaders, ...dynamicHeaders].map(csvEscape).join(',');
  return `${headerLine}\n`;
}

function normalizedGroupLevelLabelsFromSettings(settings) {
  return (Array.isArray(settings?.groupLevelLabels) ? settings.groupLevelLabels : [])
    .map((label) => String(label ?? '').trim())
    .filter(Boolean)
    .slice(0, 5);
}

// A downstream client's own Rhythm Engine contract dates, stored on its
// organisation settings. Returns null when none have been set.
function clientContractDatesFromSettings(settings) {
  const raw = settings && typeof settings === 'object' ? settings.rhythmEngineContract : null;
  if (!raw || typeof raw !== 'object') return null;
  const start = raw.start || null;
  const end = raw.end || null;
  if (!start && !end) return null;
  return { start, end };
}

function parseContractDatesBody(body) {
  const read = (key) => {
    const v = body[key];
    if (v == null || v === '') return { value: null };
    const d = new Date(String(v));
    if (Number.isNaN(d.getTime())) return { error: `${key} must be a date` };
    return { value: d.toISOString() };
  };
  const s = read('contractStart');
  if (s.error) return { error: s.error };
  const e = read('contractEnd');
  if (e.error) return { error: e.error };
  if (s.value && e.value && new Date(e.value) < new Date(s.value)) {
    return { error: 'Contract end must be on or after the contract start.' };
  }
  return { start: s.value, end: e.value };
}

/**
 * White-label details for a Practitioner's client's invite emails: the
 * Practitioner's logo (used when the client has none), display name
 * ("Powered by" line) and primary colour (CTA button). Empty when the
 * client is not under a Practitioner or white-label is switched off.
 */
async function practitionerInviteBranding(org) {
  try {
    const brand = await resolveBrandForOrganization(org);
    if (!brand || brand.source !== 'licensee_parent_for_downstream') return {};
    const licensee = await Organization.getOrganization(brand.licenseeOrganizationId);
    return {
      practitionerLogoFilename: licensee?.company_logo_filename || null,
      practitionerName: brand.displayName || null,
      practitionerColor: brand.primaryColor || null,
      practitionerTextColor: brand.primaryColor ? readableTextColor(brand.primaryColor) : null,
    };
  } catch (e) {
    console.error('Could not resolve Practitioner branding for an invite:', e);
    return {};
  }
}

export function registerPlatformOrgRoutes(router) {
  // PT-04: was a local role-only gate shadowing the shared middleware of
  // the same name. Uses the shared gate (role + platform-admin MFA) so
  // this file tracks the admin contract instead of drifting from it.
  const requirePlatformAdminRole = sharedRequirePlatformAdminRole;

  // Editing a client's own Configurations (name, service catalog, group
  // levels, status) is a different permission from platform-wide Settings
  // or Users: Platform tier should be able to make these changes like
  // Admin, and Basic tier should be able to for clients within their tagged
  // Business Units. Licensee requesters are completely unaffected — still
  // admin-only, exactly as before this tier system existed.
  const requireClientConfigEditAccess = async (req, res, next) => {
    try {
      const requesterOrg = req.workspaceOrganization;
      if (requesterOrg?.kind !== 'platform') {
        if (req.user?.role !== 'admin') {
          return res.status(403).json({ error: 'Admin only' });
        }
        return next();
      }
      if (req.user?.role === 'admin' || req.user?.role === 'platform') return next();
      if (req.user?.role === 'basic') {
        const target = await Organization.getOrganization(req.params.id);
        if (target?.kind === 'client') {
          const businessUnits = await User.getBusinessUnitsForUser(req.user.id);
          if (organizationVisibleToBusinessUnits(target.settings, businessUnits)) return next();
        }
      }
      return res.status(403).json({ error: 'Not allowed to edit this organization' });
    } catch (e) {
      next(e);
    }
  };

  /** See canCreateClientOrganization above for why Platform tier is in. */
  const requireClientCreateAccess = (req, res, next) => {
    if (!canCreateClientOrganization(req.workspaceOrganization?.kind, req.user?.role)) {
      return res.status(403).json({ error: 'Admin only' });
    }
    if (!platformAdminMfaSatisfied(req)) {
      return res.status(403).json(mfaFailureBody(req.user));
    }
    next();
  };

  router.get('/organizations', async (req, res) => {
    const requesterOrg = req.workspaceOrganization;
    if (requesterOrg?.kind === 'licensee') {
      const rows = await Organization.listClientOrganizationsForParent(
        requesterOrg.id,
        parsePagination(req.query)
      );
      return res.json({ organizations: rows });
    }
    // Platform-org Admin and Platform tiers get full, unrestricted visibility
    // (BU tags are cosmetic for them). Basic tier is scoped to Clients whose
    // enabled service catalog maps into one of their tagged Business Units.
    if (req.user?.role === 'admin' || req.user?.role === 'platform') {
      const rows = await Organization.listClientAndLicenseeOrganizations(parsePagination(req.query));
      return res.json({ organizations: rows });
    }
    if (req.user?.role === 'basic') {
      const businessUnits = await User.getBusinessUnitsForUser(req.user.id);
      if (!businessUnits.length) return res.json({ organizations: [] });
      const rows = await Organization.listClientAndLicenseeOrganizations(parsePagination(req.query));
      const scoped = rows.filter((row) => organizationVisibleToBusinessUnits(row.settings, businessUnits));
      return res.json({ organizations: scoped });
    }
    // Legacy fallback for the historical 'employee' role, which platform-org
    // users no longer use post-migration — kept only for safety.
    const assignedOrgIds = await PlatformUserClientAssignment.listAssignedClientOrgIdsForUser(req.user.id);
    if (!assignedOrgIds.length) return res.json({ organizations: [] });
    const rows = await Organization.listClientOrganizationsByIds(assignedOrgIds, parsePagination(req.query));
    res.json({ organizations: rows });
  });

  router.get('/service-catalog', requirePlatformAdminRole, async (req, res) => {
    if (req.workspaceOrganization?.kind === 'licensee') {
      // Licensees never edit their service catalog: only RE/Other are exposed
      // when they provision downstream client orgs.
      return res.json({ services: LICENSEE_DOWNSTREAM_SERVICE_CATALOG });
    }
    const platformOrg = await Organization.getOrganization(req.user.organizationId);
    if (!platformOrg || platformOrg.kind !== 'platform') {
      return res.status(404).json({ error: 'Platform organization not found' });
    }
    return res.json({
      services: clientServiceCatalogFromPlatformSettings(platformOrg.settings),
    });
  });

  router.patch('/service-catalog', requirePlatformAdminRole, async (req, res) => {
    if (req.workspaceOrganization?.kind !== 'platform') {
      return res.status(403).json({ error: 'Only platform admins can edit the service catalog' });
    }
    const body = req.body || {};
    if (!Object.prototype.hasOwnProperty.call(body, 'services')) {
      return res.status(400).json({ error: 'services is required' });
    }
    if (!Array.isArray(body.services)) {
      return res.status(400).json({ error: 'services must be an array' });
    }
    const nextCatalog = normalizeClientServiceCatalog(body.services, { fallbackToDefaults: false });
    const updated = await Organization.updateOrganizationSettings(req.user.organizationId, {
      serviceCatalog: nextCatalog,
    });
    if (!updated || updated.kind !== 'platform') {
      return res.status(404).json({ error: 'Platform organization not found' });
    }
    return res.json({ services: nextCatalog });
  });

  router.get('/pulse-link-invites/default-templates', requirePlatformAdminRole, async (req, res) => {
    const platformOrg = await Organization.getOrganization(req.user.organizationId);
    if (!platformOrg || platformOrg.kind !== 'platform') {
      return res.status(404).json({ error: 'Platform organization not found' });
    }
    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint);
    const templateTimepointKey = normalizePulseInviteTemplateTimepointKey(timepointPhase);
    return res.json({
      templates: pulseInviteDefaultTemplatesPayload(platformOrg, templateTimepointKey),
      timepoint: internalTimepointToPulseStage(templateTimepointKey),
      placeholders: PULSE_INVITE_TEMPLATE_PLACEHOLDERS,
    });
  });

  router.put('/pulse-link-invites/default-templates', requirePlatformAdminRole, async (req, res) => {
    const platformOrg = await Organization.getOrganization(req.user.organizationId);
    if (!platformOrg || platformOrg.kind !== 'platform') {
      return res.status(404).json({ error: 'Platform organization not found' });
    }
    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint);
    const templateTimepointKey = normalizePulseInviteTemplateTimepointKey(timepointPhase);
    const audience = String(req.body?.audience || '')
      .trim()
      .toLowerCase();
    if (!PULSE_INVITE_TEMPLATE_AUDIENCES.has(audience)) {
      return res.status(400).json({ error: 'audience must be staff or manager' });
    }
    const subject = String(req.body?.subject || '').trim();
    if (!subject) return res.status(400).json({ error: 'subject is required' });
    if (subject.length > PULSE_INVITE_TEMPLATE_MAX_SUBJECT_LENGTH) {
      return res.status(400).json({
        error: `subject must be ${PULSE_INVITE_TEMPLATE_MAX_SUBJECT_LENGTH} characters or less`,
      });
    }
    const bodyHtml = String(req.body?.bodyHtml || '').trim();
    if (!bodyHtml) return res.status(400).json({ error: 'bodyHtml is required' });
    if (bodyHtml.length > PULSE_INVITE_TEMPLATE_MAX_BODY_LENGTH) {
      return res.status(400).json({
        error: `bodyHtml is too long (max ${PULSE_INVITE_TEMPLATE_MAX_BODY_LENGTH} chars)`,
      });
    }
    const existingDefaults =
      platformOrg.settings?.pulseInviteDefaultEmailTemplates &&
      typeof platformOrg.settings.pulseInviteDefaultEmailTemplates === 'object'
        ? platformOrg.settings.pulseInviteDefaultEmailTemplates
        : {};
    const scopedDefaults = pulseInviteTemplateBucketByTimepoint(existingDefaults, templateTimepointKey);
    const updated = await Organization.updateOrganizationSettings(platformOrg.id, {
      pulseInviteDefaultEmailTemplates: {
        ...existingDefaults,
        [templateTimepointKey]: {
          ...scopedDefaults,
          [audience]: {
            subject,
            bodyHtml,
            updatedAt: new Date().toISOString(),
            updatedByUserId: req.user.id,
          },
        },
      },
    });
    if (!updated || updated.kind !== 'platform') {
      return res.status(404).json({ error: 'Platform organization not found' });
    }
    return res.json({
      templates: pulseInviteDefaultTemplatesPayload(updated, templateTimepointKey),
      timepoint: internalTimepointToPulseStage(templateTimepointKey),
      placeholders: PULSE_INVITE_TEMPLATE_PLACEHOLDERS,
    });
  });

  router.get('/pulse-link-invites/default-survey-start-templates', requirePlatformAdminRole, async (req, res) => {
    const platformOrg = await Organization.getOrganization(req.user.organizationId);
    if (!platformOrg || platformOrg.kind !== 'platform') {
      return res.status(404).json({ error: 'Platform organization not found' });
    }
    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint);
    const templateTimepointKey = normalizePulseInviteTemplateTimepointKey(timepointPhase);
    return res.json({
      templates: pulseSurveyStartDefaultTemplatesPayload(platformOrg, templateTimepointKey),
      timepoint: internalTimepointToPulseStage(templateTimepointKey),
    });
  });

  router.put('/pulse-link-invites/default-survey-start-templates', requirePlatformAdminRole, async (req, res) => {
    const platformOrg = await Organization.getOrganization(req.user.organizationId);
    if (!platformOrg || platformOrg.kind !== 'platform') {
      return res.status(404).json({ error: 'Platform organization not found' });
    }
    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint);
    const templateTimepointKey = normalizePulseInviteTemplateTimepointKey(timepointPhase);
    const audience = String(req.body?.audience || '')
      .trim()
      .toLowerCase();
    if (!PULSE_INVITE_TEMPLATE_AUDIENCES.has(audience)) {
      return res.status(400).json({ error: 'audience must be staff or manager' });
    }
    const bodyHtml = surveyStartBodyHtmlFromRequest(req.body);
    if (!stripHtmlToText(bodyHtml)) return res.status(400).json({ error: 'bodyHtml is required' });
    if (bodyHtml.length > PULSE_SURVEY_START_TEMPLATE_MAX_TEXT_LENGTH) {
      return res.status(400).json({
        error: `bodyHtml must be ${PULSE_SURVEY_START_TEMPLATE_MAX_TEXT_LENGTH} characters or less`,
      });
    }
    const existingDefaults =
      platformOrg.settings?.pulseInviteDefaultSurveyStartTemplates
      && typeof platformOrg.settings.pulseInviteDefaultSurveyStartTemplates === 'object'
        ? platformOrg.settings.pulseInviteDefaultSurveyStartTemplates
        : {};
    const scopedDefaults = pulseInviteTemplateBucketByTimepoint(existingDefaults, templateTimepointKey);
    const updated = await Organization.updateOrganizationSettings(platformOrg.id, {
      pulseInviteDefaultSurveyStartTemplates: {
        ...existingDefaults,
        [templateTimepointKey]: {
          ...scopedDefaults,
          [audience]: {
            bodyHtml,
            updatedAt: new Date().toISOString(),
            updatedByUserId: req.user.id,
          },
        },
      },
    });
    if (!updated || updated.kind !== 'platform') {
      return res.status(404).json({ error: 'Platform organization not found' });
    }
    return res.json({
      templates: pulseSurveyStartDefaultTemplatesPayload(updated, templateTimepointKey),
      timepoint: internalTimepointToPulseStage(templateTimepointKey),
    });
  });

  // Welcome email sent to the first admin of a newly created licensee org.
  // Stored on the platform org (global, single-template) so platform admins
  // edit it once and every subsequent licensee creation pulls from it.
  router.get('/licensee-welcome-email-template', requirePlatformAdminRole, async (req, res) => {
    const platformOrg = await Organization.getOrganization(req.user.organizationId);
    if (!platformOrg || platformOrg.kind !== 'platform') {
      return res.status(404).json({ error: 'Platform organization not found' });
    }
    return res.json({
      template: licenseeWelcomeEmailTemplateFromSettings(platformOrg.settings),
      placeholders: LICENSEE_WELCOME_TEMPLATE_PLACEHOLDERS,
    });
  });

  router.put('/licensee-welcome-email-template', requirePlatformAdminRole, async (req, res) => {
    const platformOrg = await Organization.getOrganization(req.user.organizationId);
    if (!platformOrg || platformOrg.kind !== 'platform') {
      return res.status(404).json({ error: 'Platform organization not found' });
    }
    const subject = String(req.body?.subject || '').trim();
    if (!subject) return res.status(400).json({ error: 'subject is required' });
    if (subject.length > LICENSEE_WELCOME_TEMPLATE_MAX_SUBJECT_LENGTH) {
      return res.status(400).json({
        error: `subject must be ${LICENSEE_WELCOME_TEMPLATE_MAX_SUBJECT_LENGTH} characters or less`,
      });
    }
    const bodyHtml = String(req.body?.bodyHtml || '').trim();
    if (!bodyHtml || !stripHtmlToText(bodyHtml)) {
      return res.status(400).json({ error: 'bodyHtml is required' });
    }
    if (bodyHtml.length > LICENSEE_WELCOME_TEMPLATE_MAX_BODY_LENGTH) {
      return res.status(400).json({
        error: `bodyHtml is too long (max ${LICENSEE_WELCOME_TEMPLATE_MAX_BODY_LENGTH} chars)`,
      });
    }
    const updated = await Organization.updateOrganizationSettings(platformOrg.id, {
      licenseeWelcomeEmailTemplate: {
        subject,
        bodyHtml,
        updatedAt: new Date().toISOString(),
        updatedByUserId: req.user.id,
      },
    });
    if (!updated || updated.kind !== 'platform') {
      return res.status(404).json({ error: 'Platform organization not found' });
    }
    return res.json({
      template: licenseeWelcomeEmailTemplateFromSettings(updated.settings),
      placeholders: LICENSEE_WELCOME_TEMPLATE_PLACEHOLDERS,
    });
  });

  router.post('/organizations', requireClientCreateAccess, handleOrgLogoPlatformUpload, async (req, res) => {
    try {
      const name = req.body.name;
      if (!name || !String(name).trim()) {
        return res.status(400).json({ error: 'Name is required' });
      }
      const adminEmail = req.body.adminEmail;
      const addrRaw = req.body.companyAddress ?? req.body.address;
      const requesterOrg = req.workspaceOrganization;
      const isLicenseeRequester = requesterOrg?.kind === 'licensee';

      const requestedServiceIds = parseMultipartServiceIds(
        req.body.clientServiceIds ?? req.body['clientServiceIds[]']
      );

      let allowedServiceIds = null;
      let parentOrganizationId = null;
      let createdKind = 'client';

      if (isLicenseeRequester) {
      // Licensees may only provision plain client orgs under themselves and
      // are limited to the locked downstream service catalog (RE/Other).
      parentOrganizationId = requesterOrg.id;
      allowedServiceIds = new Set(LICENSEE_DOWNSTREAM_SERVICE_IDS);
      if (requestedServiceIds && requestedServiceIds.includes(CLIENT_SERVICE_LICENSEE)) {
        return res.status(403).json({
          error: 'Licensees cannot grant the Rhythm Engine Licensee service',
        });
      }
      } else {
      // Platform admins use the full configured catalog. Selecting the
      // licensee service flips the new org into a licensee tenant rooted
      // under this platform org.
      const platformOrg = await Organization.getOrganization(req.user.organizationId);
      const catalog = clientServiceCatalogFromPlatformSettings(platformOrg?.settings);
      allowedServiceIds = new Set(catalog.map((service) => service.id));
      if (
        requestedServiceIds &&
        requestedServiceIds.includes(CLIENT_SERVICE_LICENSEE) &&
        allowedServiceIds.has(CLIENT_SERVICE_LICENSEE)
      ) {
        // Standing up a Practitioner tenant is a commercial decision, not
        // part of working an opportunity — Platform tier can create plain
        // clients here but not this.
        if (req.user?.role !== 'admin') {
          return res.status(403).json({
            error: 'Only an Admin can set a client up as a Rhythm Engine Practitioner.',
          });
        }
        createdKind = 'licensee';
        parentOrganizationId = platformOrg?.id || null;
      }
    }

      let normalizedServiceIds = null;
      if (requestedServiceIds) {
      normalizedServiceIds = normalizeServiceIds(requestedServiceIds, allowedServiceIds);
      if (normalizedServiceIds == null) {
        return res.status(400).json({ error: 'clientServiceIds must be an array' });
      }
      const invalid = requestedServiceIds.filter((id) => !allowedServiceIds.has(id));
      if (invalid.length) {
        return res.status(400).json({
          error: 'One or more services are not available to this account',
          invalidServiceIds: invalid,
        });
      }
    }

      // Checked here, before any row is written. The duplicate-admin check
      // used to sit after createOrganization, so a clash returned 409 with
      // the organisation already persisted and no admin attached to it —
      // and each retry of the same form left behind another orphan (slugs
      // auto-suffix on collision, so identical names never stopped it).
      if (adminEmail && String(adminEmail).trim()) {
        const existingAdmin = await User.findUserByEmail(String(adminEmail).trim());
        if (existingAdmin) {
          return res.status(409).json({ error: 'A user with this email already exists' });
        }
      }

      // A Practitioner creating a client with an admin draws on its shared
      // admin pool; refuse before anything is written.
      if (isLicenseeRequester && adminEmail && String(adminEmail).trim()) {
        const limitError = await checkAdminLimit(requesterOrg);
        if (limitError) return res.status(limitError.status).json({ error: limitError.error });
      }

      // Attaching an Enterprise licence is the other commercial escalation
      // Platform tier does not get. Refused up front for the same reason as
      // the check above — never half-create the organisation first.
      if (
        createdKind === 'client'
        && !isLicenseeRequester
        && parseMultipartBool(req.body.enterpriseLicence)
        && req.user?.role !== 'admin'
      ) {
        return res.status(403).json({
          error: 'Only an Admin can attach an Enterprise licence. Create the client without one and ask an Admin to add it.',
        });
      }

      const initialSettings = {};
      if (addrRaw != null && String(addrRaw).trim()) {
      initialSettings.companyAddress = String(addrRaw).trim();
    }
      if (normalizedServiceIds && normalizedServiceIds.length) {
      initialSettings.services = normalizedServiceIds;
    }

      let org = await Organization.createOrganization(
      name.trim(),
      initialSettings,
      createdKind,
      undefined,
      { parentOrganizationId }
    );
      if (createdKind === 'licensee') {
      try {
        await LicenseConfig.createDefaultForLicensee(org.id);
      } catch (e) {
        console.error('Failed to create licence_config row for licensee org:', e);
      }
    }
      // Standalone "Enterprise" clients carry their own licence directly
      // instead of sitting under a Practitioner (licensee) shell — only
      // platform admins can set this up (a licensee's own downstream
      // clients always inherit from their parent, never their own row).
      if (
      createdKind === 'client'
      && !isLicenseeRequester
      && parseMultipartBool(req.body.enterpriseLicence)
      && organizationHasService(org.settings, CLIENT_SERVICE_PULSE)
    ) {
      // There is now a single Enterprise tier; enterpriseLicenceTier from
      // older clients is ignored.
      try {
        await LicenseConfig.createDefaultForLicensee(org.id, { tier: 'enterprise' });
      } catch (e) {
        console.error('Failed to create licence_config row for Enterprise client:', e);
      }
      // Portal access and licence tier used to be two separate choices —
      // picking Enterprise here still left clientPortalTier at its
      // 'standard' default, so the client's own admins/employees had no
      // self-service Dashboard/Users/Tasks/Rhythm Engine access until a
      // platform admin found and flipped the separate Portal access
      // control after the fact. An Enterprise licence now carries
      // Enterprise portal access with it.
      try {
        const updated = await Organization.updateOrganizationSettings(org.id, { clientPortalTier: 'enterprise' });
        if (updated) org = updated;
      } catch (e) {
        console.error('Failed to set portal access tier for new Enterprise client:', e);
      }
    }
      // A Guided client (Rhythm Engine on, run by Outlier, no Enterprise
      // licence) gets its own licence at the same default limits as
      // Enterprise. The 'guided' tier keeps it on the Guided portal.
      if (
      createdKind === 'client'
      && !isLicenseeRequester
      && !parentOrganizationId
      && !parseMultipartBool(req.body.enterpriseLicence)
      && organizationHasService(org.settings, CLIENT_SERVICE_PULSE)
    ) {
      try {
        await LicenseConfig.createDefaultForLicensee(org.id, { tier: 'guided' });
      } catch (e) {
        console.error('Failed to create licence_config row for Guided client:', e);
      }
    }
      try {
      // Licensee orgs do not run pulse sessions themselves; their own
      // downstream clients each get default sessions when needed.
      if (createdKind === 'client' && organizationHasService(org.settings, CLIENT_SERVICE_PULSE)) {
        await ensureDefaultPulseSessionsForOrg(org.id);
      }
      } catch (e) {
      console.error('Failed to create default pulse sessions for new org:', e);
    }
      if (req.file) {
      const ext = extensionForUpload(req.file);
      const base = `org-${org.id}${ext || '.png'}`;
      try {
        await fs.promises.writeFile(orgLogoFilePath(base), req.file.buffer);
        await mirrorOrgLogo(base, req.file.buffer);
        const updated = await Organization.setCompanyLogoFilename(org.id, base);
        if (updated) org = updated;
      } catch (e) {
        console.error(e);
      }
    }
      if (adminEmail && String(adminEmail).trim()) {
      let sendWelcomeEmail = parseMultipartBool(req.body.sendWelcomeEmail);
      let enableLogin = parseMultipartBool(req.body.enableLogin);
      // Licensee-created client admins are intentionally non-login users,
      // and so are a Guided client's: Outlier runs Rhythm Engine for it.
      const isGuidedCreate = createdKind === 'client'
        && !parseMultipartBool(req.body.enterpriseLicence)
        && organizationHasService(org.settings, CLIENT_SERVICE_PULSE);
      if (isLicenseeRequester || isGuidedCreate) {
        sendWelcomeEmail = false;
        enableLogin = false;
      }
      if (sendWelcomeEmail) {
        enableLogin = true;
      }
      const passwordHash = await bcrypt.hash(randomBytes(32).toString('base64url'), 12);
      const adminFirstName = req.body.adminFirstName;
      const adminLastName = req.body.adminLastName;
      const row = await User.createUserWithProfile({
        email: String(adminEmail).trim(),
        passwordHash,
        role: 'admin',
        organizationId: org.id,
        firstName: adminFirstName,
        lastName: adminLastName,
        loginEnabled: enableLogin,
      });
      let outRow = await User.findUserById(row.id);
      let welcomeEmailSent = false;
      if (sendWelcomeEmail) {
        const baseUrl = resolveCrmAppBaseUrl();
        if (baseUrl && isResendConfigured()) {
          try {
            const resetToken = await PasswordResetToken.createResetToken(row.id, {
              expiresInMs: CLIENT_FIRST_ADMIN_WELCOME_RESET_MS,
            });
            const loginUrl = `${baseUrl}/login`;
            const setPasswordUrl = `${baseUrl}/reset-password/${resetToken}`;
            const displayName = [adminFirstName, adminLastName]
              .map((s) => String(s || '').trim())
              .filter(Boolean)
              .join(' ');
            if (createdKind === 'licensee') {
              // Pull the editable subject/body from CRM settings (platform org).
              // Falls back to the default template inside sendLicenseeWelcomeEmail
              // if no override has been saved yet.
              const platformOrgForTemplate = await Organization.getOrganization(req.user.organizationId);
              const licenseeTemplate = licenseeWelcomeEmailTemplateFromSettings(
                platformOrgForTemplate?.settings
              );
              await sendLicenseeWelcomeEmail(
                String(adminEmail).trim(),
                displayName,
                loginUrl,
                setPasswordUrl,
                org.name,
                { subject: licenseeTemplate.subject, bodyHtml: licenseeTemplate.bodyHtml }
              );
            } else {
              await sendPlatformWelcomeEmail(
                String(adminEmail).trim(),
                displayName,
                loginUrl,
                setPasswordUrl,
                org.name,
          { brand: EMAIL_BRAND_RHYTHM_ENGINE }
        );
            }
            welcomeEmailSent = true;
          } catch (e) {
            console.error('Client first admin welcome email failed:', e);
          }
        }
      }
      auditFromRequest(req)({
        action: AUDIT_ACTIONS.ORG_CREATE,
        targetType: 'organization',
        targetId: org.id,
        targetOrganizationId: org.id,
        metadata: {
          kind: org.kind,
          name: org.name,
          parentOrganizationId: org.parent_organization_id || null,
          firstAdminUserId: outRow?.id || null,
          welcomeEmailSent,
        },
      });
        return res.status(201).json({
        organization: org,
        firstUser: publicStaffUser(outRow),
        welcomeEmailRequested: sendWelcomeEmail,
        welcomeEmailSent,
      });
      }
      auditFromRequest(req)({
      action: AUDIT_ACTIONS.ORG_CREATE,
      targetType: 'organization',
      targetId: org.id,
      targetOrganizationId: org.id,
      metadata: {
        kind: org.kind,
        name: org.name,
        parentOrganizationId: org.parent_organization_id || null,
      },
    });
      res.status(201).json({ organization: org });
    } catch (error) {
      if (error?.code === '23505' && String(error?.constraint || '').toLowerCase().includes('slug')) {
        return res.status(409).json({ error: 'A company with that slug already exists. Try a different name.' });
      }
      console.error('Create organization failed:', error);
      return res.status(500).json({ error: 'Could not create organization.' });
    }
  });

  router.patch('/organizations/:id', requireClientConfigEditAccess, async (req, res) => {
    const { name, settings, clientStatus, relationshipStatus } = req.body;
    if (name === undefined && settings === undefined && clientStatus === undefined && relationshipStatus === undefined) {
      return res.status(400).json({ error: 'Nothing to update' });
    }
    const requesterOrg = req.workspaceOrganization;
    const isLicenseeRequester = requesterOrg?.kind === 'licensee';
    if (isLicenseeRequester) {
      const owns = await Organization.isClientOrganizationOwnedByParent(
        req.params.id,
        requesterOrg.id
      );
      if (!owns) return res.status(404).json({ error: 'Organization not found' });
    }
    let normalizedClientStatus;
    if (clientStatus !== undefined) {
      normalizedClientStatus = normalizeClientStatus(clientStatus);
      if (!normalizedClientStatus) {
        return res.status(400).json({
          error:
            'clientStatus must be one of: client-current, client-previous, prospect-warm, prospect-cold, prospect-lost, prospect-new, prospect-active-campaign, do-not-call-contact-blocked',
        });
      }
    }
    let normalizedRelationshipStatus;
    if (relationshipStatus !== undefined) {
      normalizedRelationshipStatus = normalizeRelationshipStatus(relationshipStatus);
      if (!normalizedRelationshipStatus) {
        return res.status(400).json({
          error: 'relationshipStatus must be one of: warm, cold, lost, new',
        });
      }
    }
    let settingsPatch = settings;
    if (settings !== undefined) {
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        return res.status(400).json({ error: 'settings must be an object' });
      }
      settingsPatch = { ...settings };
      if (Object.prototype.hasOwnProperty.call(settingsPatch, 'groupLevels')) {
        if (settingsPatch.groupLevels == null || settingsPatch.groupLevels === '') {
          settingsPatch.groupLevels = null;
        } else {
          const parsed = Number.parseInt(String(settingsPatch.groupLevels), 10);
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > 5) {
            return res.status(400).json({ error: 'settings.groupLevels must be an integer from 1 to 5' });
          }
          settingsPatch.groupLevels = parsed;
        }
      }
      if (Object.prototype.hasOwnProperty.call(settingsPatch, 'groupLevelLabels')) {
        if (settingsPatch.groupLevelLabels == null || settingsPatch.groupLevelLabels === '') {
          settingsPatch.groupLevelLabels = null;
        } else if (!Array.isArray(settingsPatch.groupLevelLabels)) {
          return res.status(400).json({ error: 'settings.groupLevelLabels must be an array' });
        } else {
          const labels = settingsPatch.groupLevelLabels
            .slice(0, 5)
            .map((label) => String(label ?? '').trim());
          if (labels.length === 0 || labels.some((label) => !label)) {
            return res.status(400).json({ error: 'settings.groupLevelLabels must contain 1-5 non-empty labels' });
          }
          settingsPatch.groupLevelLabels = labels;
        }
      }
      if (
        settingsPatch.groupLevels != null &&
        Array.isArray(settingsPatch.groupLevelLabels) &&
        settingsPatch.groupLevelLabels.length !== settingsPatch.groupLevels
      ) {
        return res.status(400).json({ error: 'settings.groupLevelLabels length must match settings.groupLevels' });
      }
      if (Object.prototype.hasOwnProperty.call(settingsPatch, 'clientPortalTier')) {
        // A Guided or Enterprise licence fixes the client's portal access;
        // changing it here would change the licence type by the back door.
        const licence = await LicenseConfig.getForOrganization(req.params.id);
        const lockedPortal = LicenseConfig.portalTierForLicenceTier(licence?.licence_tier);
        const requestedPortal = String(settingsPatch.clientPortalTier || '').trim().toLowerCase() === 'enterprise'
          ? 'enterprise'
          : 'standard';
        if (lockedPortal && lockedPortal !== requestedPortal) {
          return res.status(400).json({
            error: 'Portal access follows this client\'s licence type, which is set at creation and cannot be changed.',
          });
        }
      }
      if (Object.prototype.hasOwnProperty.call(settingsPatch, 'services')) {
        // The Rhythm Engine Licensee service can only take effect at company
        // creation time, where it flips a brand-new org into a licensee
        // tenant. An existing org's kind never changes after creation, so
        // granting this service here would silently do nothing while
        // implying the client gained licensee/Rhythm Engine access.
        if (
          Array.isArray(settingsPatch.services) &&
          settingsPatch.services.includes(CLIENT_SERVICE_LICENSEE)
        ) {
          return res.status(403).json({
            error: 'The Rhythm Engine Licensee service can only be granted when creating a new company.',
          });
        }
        // Rhythm Engine survey links only ever resolve for kind === 'client'
        // orgs (see requirePulseLink in pulseLink.js) — a licensee can only
        // enable it on its own downstream clients, never on itself, or every
        // respondent link generated from it would silently 403.
        if (Array.isArray(settingsPatch.services) && settingsPatch.services.includes(CLIENT_SERVICE_PULSE)) {
          const targetOrg = await Organization.getOrganization(req.params.id);
          if (targetOrg && targetOrg.kind !== 'client') {
            return res.status(403).json({
              error: 'Rhythm Engine can only be enabled on a client, not on a licensee directly. Create a downstream client for this licensee and enable it there.',
            });
          }
        }
        let allowedServiceIds;
        if (isLicenseeRequester) {
          allowedServiceIds = new Set(LICENSEE_DOWNSTREAM_SERVICE_IDS);
        } else {
          const platformOrg = await Organization.getOrganization(req.user.organizationId);
          const catalog = clientServiceCatalogFromPlatformSettings(platformOrg?.settings);
          allowedServiceIds = new Set(catalog.map((service) => service.id));
        }
        const normalized = normalizeServiceIds(settingsPatch.services, allowedServiceIds);
        if (normalized == null) {
          return res.status(400).json({ error: 'settings.services must be an array' });
        }
        settingsPatch.services = normalized;
        if (Object.prototype.hasOwnProperty.call(settingsPatch, 'pulseEnabled')) {
          delete settingsPatch.pulseEnabled;
        }
      }
    }
    const beforeOrg = await Organization.getOrganization(req.params.id);
    // Rhythm Engine switched on later for a standalone client that has no
    // licence yet: it gets an Enterprise licence (fixed from then on), the
    // same as picking Enterprise on the new-client form. Attaching an
    // Enterprise licence is Admin-only there, so it is here too.
    const needsLaterEnterpriseLicence = Boolean(
      settingsPatch?.services
      && beforeOrg
      && beforeOrg.kind === 'client'
      && !beforeOrg.parent_organization_id
      && !organizationHasService(beforeOrg.settings, CLIENT_SERVICE_PULSE)
      && settingsPatch.services.includes(CLIENT_SERVICE_PULSE)
      && !(await LicenseConfig.getForOrganization(beforeOrg.id))
    );
    if (needsLaterEnterpriseLicence && req.user?.role !== 'admin') {
      return res.status(403).json({
        error: 'Turning on Rhythm Engine for this client attaches an Enterprise licence, which only an Admin can do.',
      });
    }
    const updated = await Organization.updateOrganizationClient(req.params.id, {
      name,
      settings: settingsPatch,
      clientStatus: normalizedClientStatus,
      relationshipStatus: normalizedRelationshipStatus,
    });
    if (!updated) return res.status(404).json({ error: 'Organization not found' });
    if (needsLaterEnterpriseLicence) {
      try {
        await LicenseConfig.createDefaultForLicensee(updated.id, { tier: 'enterprise' });
        if (clientPortalTierFromOrganizationSettings(updated.settings) !== 'enterprise') {
          await Organization.updateOrganizationSettings(updated.id, { clientPortalTier: 'enterprise' });
        }
      } catch (e) {
        console.error('Failed to attach Enterprise licence when Rhythm Engine was enabled:', e);
      }
    }
    if (
      settingsPatch?.services &&
      organizationHasService(updated.settings, CLIENT_SERVICE_PULSE)
    ) {
      try {
        await ensureDefaultPulseSessionsForOrg(req.params.id);
      } catch (e) {
        console.error('Failed to create default pulse sessions on service enable:', e);
      }
    }
    const diffPaths = [];
    if (name !== undefined) diffPaths.push('name');
    if (clientStatus !== undefined) diffPaths.push('client_status');
    if (relationshipStatus !== undefined) diffPaths.push('relationship_status');
    if (settingsPatch) {
      for (const key of Object.keys(settingsPatch)) diffPaths.push(`settings.${key}`);
    }
    const fieldChanges = diffFields(beforeOrg, updated, diffPaths);
    const auditRow = await auditFromRequest(req)({
      action: AUDIT_ACTIONS.ORG_UPDATE,
      targetType: 'organization',
      targetId: updated.id,
      targetOrganizationId: updated.id,
      metadata: {
        kind: updated.kind,
        nameChanged: name !== undefined,
        settingsKeys: settingsPatch ? Object.keys(settingsPatch) : [],
        clientStatusChanged: clientStatus !== undefined,
        relationshipStatusChanged: relationshipStatus !== undefined,
        fieldChanges,
      },
    });
    if (Object.keys(fieldChanges).length > 0) {
      await EntityFieldHistory.recordFieldChanges({
        organizationId: updated.id,
        entityType: 'organization',
        entityId: updated.id,
        changes: fieldChanges,
        changedBy: req.user?.id || null,
        auditEventId: auditRow?.id || null,
      });
    }
    res.json(updated);
  });

  router.delete('/organizations/:id', requirePlatformAdminRole, async (req, res) => {
    const org = await Organization.getOrganization(req.params.id);
    const requesterOrg = req.workspaceOrganization;
    if (!org || (org.kind !== 'client' && org.kind !== 'licensee')) {
      return res.status(404).json({ error: 'Organization not found' });
    }
    if (requesterOrg?.kind === 'licensee') {
      if (org.kind !== 'client' || org.parent_organization_id !== requesterOrg.id) {
        return res.status(404).json({ error: 'Organization not found' });
      }
    }
    if (org.company_logo_filename) {
      const logoPath = orgLogoFilePath(req.params.id, org.company_logo_filename);
      try {
        fs.unlinkSync(logoPath);
      } catch { /* file may already be gone */ }
      await forgetOrgLogo(org.company_logo_filename);
    }
    const deleted = await Organization.deleteOrganization(req.params.id);
    if (!deleted) return res.status(404).json({ error: 'Organization not found' });
    auditFromRequest(req)({
      action: AUDIT_ACTIONS.ORG_DELETE,
      targetType: 'organization',
      targetId: org.id,
      targetOrganizationId: org.parent_organization_id || org.id,
      metadata: {
        kind: org.kind,
        name: org.name,
        parentOrganizationId: org.parent_organization_id || null,
      },
    });
    res.status(204).end();
  });

  router.get('/organizations/:id/users', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) {
      return res.status(404).json({ error: 'Organization not found' });
    }
    const role = req.query.role;
    const users = await User.listUsersForOrg(req.params.id, {
      role: role === 'admin' || role === 'employee' ? role : undefined,
      includeDeactivated: true,
      ...parsePagination(req.query),
    });
    res.json({ users: users.map(publicStaffUser) });
  });

  router.patch('/organizations/:id/users/:userId', async (req, res) => {
    const orgId = req.params.id;
    const { userId } = req.params;
    const target = await assertClientUserInOrg(orgId, userId, req.user);
    if (!target) return res.status(404).json({ error: 'User not found' });
    const body = req.body || {};
    const patch = {};
    if ('firstName' in body) patch.firstName = body.firstName;
    if ('lastName' in body) patch.lastName = body.lastName;
    if ('email' in body) patch.email = body.email;
    if ('role' in body) patch.role = body.role;
    if ('loginEnabled' in body) patch.loginEnabled = body.loginEnabled;
    if (!Object.keys(patch).length) {
      return res.status(400).json({ error: 'Nothing to update' });
    }
    if ('email' in patch) {
      const em = String(patch.email).toLowerCase().trim();
      if (!em) return res.status(400).json({ error: 'Email is required' });
      const ex = await User.findUserByEmail(em);
      if (ex && String(ex.id) !== String(userId)) {
        return res.status(409).json({ error: 'A user with this email already exists' });
      }
      patch.email = em;
    }
    if (patch.loginEnabled === true || patch.loginEnabled === 'true') {
      const targetOrg = await Organization.getOrganization(orgId);
      if (isGuidedRhythmEngineClient(targetOrg)) {
        return res.status(400).json({ error: 'Guided clients do not sign in, so login cannot be enabled.' });
      }
    }
    if (patch.role === 'admin' && target.role !== 'admin') {
      const limitError = await checkAdminLimit(orgId);
      if (limitError) return res.status(limitError.status).json({ error: limitError.error });
    }
    const row = await User.updateStaffUserInOrg(userId, orgId, patch);
    if (!row) return res.status(404).json({ error: 'User not found' });
    res.json({ user: publicStaffUser(row) });
  });

  router.get('/organizations/:id/users/:userId/avatar', async (req, res) => {
    const orgId = req.params.id;
    const { userId } = req.params;
    const target = await assertClientUserInOrg(orgId, userId, req.user);
    if (!target) return res.status(404).end();
    const name = await User.getProfileAvatarFilename(userId);
    if (!name) return res.status(404).end();
    sendAvatarFileOr404(res, name);
  });

  router.post('/organizations/:id/users/:userId/avatar', handlePlatformUserCreateUpload, async (req, res) => {
    const orgId = req.params.id;
    const { userId } = req.params;
    const target = await assertClientUserInOrg(orgId, userId, req.user);
    if (!target) return res.status(404).json({ error: 'User not found' });
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }
    const prev = await User.getProfileAvatarFilename(userId);
    const ext = extensionForUpload(req.file);
    const base = `${userId}${ext || '.png'}`;
    try {
      if (prev && prev !== base) {
        try {
          await fs.promises.unlink(avatarFilePath(prev));
        } catch {
          /* ignore */
        }
      }
      await fs.promises.writeFile(avatarFilePath(base), req.file.buffer);
      await User.setProfileAvatarFilename(userId, base);
    } catch (e) {
      console.error(e);
      return res.status(500).json({ error: 'Could not save image' });
    }
    const outRow = await User.findUserById(userId);
    res.json({ user: publicStaffUser(outRow) });
  });

  router.delete('/organizations/:id/users/:userId/avatar', async (req, res) => {
    const orgId = req.params.id;
    const { userId } = req.params;
    const target = await assertClientUserInOrg(orgId, userId, req.user);
    if (!target) return res.status(404).json({ error: 'User not found' });
    const prev = await User.clearProfileAvatarFilename(userId);
    if (prev) {
      try {
        await fs.promises.unlink(avatarFilePath(prev));
      } catch {
        /* ignore */
      }
    }
    const outRow = await User.findUserById(userId);
    res.json({ user: publicStaffUser(outRow) });
  });

  router.post('/organizations/:id/invites', inviteSendLimiter, requireBodyFields(['email']), async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) {
      return res.status(404).json({ error: 'Organization not found' });
    }
    const requesterOrg = req.workspaceOrganization;
    // Users added by a Practitioner to its clients, and users of a Guided
    // client, never sign in: they are created without login or any email.
    const isLicenseeRequester = requesterOrg?.kind === 'licensee' || isGuidedRhythmEngineClient(org);
    // Enterprise client self-service admins may only ever invite other
    // admins for this MVP — force the role regardless of what the request
    // body asks for. Staff/licensee callers keep the existing behaviour.
    const isSelfServiceClientRequester = req.user.organizationKind === 'client';
    const invitedRole = isSelfServiceClientRequester
      ? 'admin'
      : req.body.invitedRole === 'admin' ? 'admin' : 'employee';
    const emailNorm = String(req.body.email || '').trim().toLowerCase();
    const firstName = req.body.firstName;
    const lastName = req.body.lastName;
    const existing = await User.findUserByEmail(emailNorm);

    if (existing) {
      const sameOrg = String(existing.organization_id) === String(org.id);
      if (!existing.deactivated_at || !sameOrg) {
        return res.status(409).json({ error: 'A user with this email already exists' });
      }
      if (invitedRole === 'admin') {
        const limitError = await checkAdminLimit(org);
        if (limitError) return res.status(limitError.status).json({ error: limitError.error });
      }
      const okRe = await User.reactivateUserInOrg(existing.id, org.id);
      if (!okRe) {
        return res.status(409).json({ error: 'A user with this email already exists' });
      }
      const passwordHash = await bcrypt.hash(randomBytes(32).toString('base64url'), 12);
      await User.updateUserPassword(existing.id, passwordHash);
      await User.updateStaffUserInOrg(existing.id, org.id, {
        firstName,
        lastName,
        role: invitedRole,
        loginEnabled: !isLicenseeRequester,
      });
      const outRow = await User.findUserById(existing.id);
      if (isLicenseeRequester) {
        auditFromRequest(req)({
          action: AUDIT_ACTIONS.USER_INVITE_SEND,
          targetType: 'user',
          targetId: outRow.id,
          targetOrganizationId: org.id,
          metadata: { invitedRole, reactivated: true, createdWithoutInvite: true },
        });
        return res.status(200).json({
          user: publicStaffUser(outRow),
          createdWithoutInvite: true,
          reactivated: true,
        });
      }
      let welcomeEmailSent = false;
      const baseUrl = resolveCrmAppBaseUrl();
      if (baseUrl && isResendConfigured()) {
        try {
          const resetToken = await PasswordResetToken.createResetToken(existing.id, {
            expiresInMs: CLIENT_FIRST_ADMIN_WELCOME_RESET_MS,
          });
          const loginUrl = `${baseUrl}/login`;
          const setPasswordUrl = `${baseUrl}/reset-password/${resetToken}`;
          const displayName = [firstName, lastName]
            .map((s) => String(s || '').trim())
            .filter(Boolean)
            .join(' ');
          await sendPlatformWelcomeEmail(
            emailNorm,
            displayName,
            loginUrl,
            setPasswordUrl,
            org.name,
          { brand: EMAIL_BRAND_RHYTHM_ENGINE }
        );
          welcomeEmailSent = true;
        } catch (e) {
          console.error('Client org user reactivation welcome email failed:', e);
        }
      }
      auditFromRequest(req)({
        action: AUDIT_ACTIONS.USER_INVITE_SEND,
        targetType: 'user',
        targetId: outRow.id,
        targetOrganizationId: org.id,
        metadata: { invitedRole, reactivated: true, welcomeEmailSent },
      });
      return res.status(200).json({
        user: publicStaffUser(outRow),
        welcomeEmailSent,
        reactivated: true,
      });
    }

    if (isLicenseeRequester) {
      const passwordHash = await bcrypt.hash(randomBytes(32).toString('base64url'), 12);
      const created = await User.createUserWithProfile({
        email: emailNorm,
        passwordHash,
        role: invitedRole,
        organizationId: org.id,
        firstName,
        lastName,
        loginEnabled: false,
      });
      const outRow = await User.findUserById(created.id);
      return res.status(201).json({
        user: publicStaffUser(outRow),
        createdWithoutInvite: true,
      });
    }
    const token = randomUUID();
    const expiresAt = orgInviteExpiryDate();
    const invite = await Invite.createInvite({
      email: emailNorm,
      token,
      organizationId: org.id,
      expiresAt,
      invitedRole,
      firstName,
      lastName,
    });
    // The invite used to be raised and then handed back as a link in a
    // toast, so nothing ever reached the invited person's inbox. The link
    // is still returned as a fallback for when Resend isn't configured.
    const inviteEmailSent = await sendOrganizationInvite({
      email: emailNorm,
      firstName,
      lastName,
      token,
      organizationName: org.name,
    });
    auditFromRequest(req)({
      action: AUDIT_ACTIONS.USER_INVITE_SEND,
      targetType: 'invite',
      targetId: String(invite.id),
      targetOrganizationId: org.id,
      metadata: { invitedRole, email: emailNorm, inviteEmailSent },
    });
    res.status(201).json({
      invite: {
        id: invite.id,
        email: invite.email,
        expiresAt: invite.expires_at,
        invitedRole: invite.invited_role,
        firstName: invite.first_name ?? '',
        lastName: invite.last_name ?? '',
      },
      inviteUrl: `/invite/${token}`,
      inviteEmailSent,
    });
  });

  router.post(
    '/organizations/:orgId/users/:userId/resend-welcome-email',
    inviteSendLimiter,
    async (req, res) => {
      const { orgId, userId } = req.params;
      const target = await assertClientUserInOrg(orgId, userId, req.user);
      if (!target) {
        return res.status(404).json({ error: 'User not found' });
      }
      const org = await Organization.getOrganization(orgId);
      if (!org) {
        return res.status(404).json({ error: 'Organization not found' });
      }
      if (isGuidedRhythmEngineClient(org)) {
        return res.status(400).json({ error: 'Guided clients do not sign in, so no welcome email is sent.' });
      }
      if (target.login_enabled === false) {
        return res.status(400).json({
          error: 'Login is disabled for this user; enable login before sending email.',
        });
      }
      const baseUrl = resolveCrmAppBaseUrl();
      if (!baseUrl) {
        return res.status(400).json({
          error:
            'Set CRM_APP_URL (or APP_URL/FRONTEND_ORIGIN fallback) to send welcome email.',
        });
      }
      if (!isResendConfigured()) {
        return res.status(503).json({
          error: 'Email is not configured',
          details: 'Add RESEND_API_KEY to send welcome email.',
        });
      }
      let welcomeEmailSent = false;
      try {
        const resetToken = await PasswordResetToken.createResetToken(target.id, {
          expiresInMs: CLIENT_FIRST_ADMIN_WELCOME_RESET_MS,
        });
        const loginUrl = `${baseUrl}/login`;
        const setPasswordUrl = `${baseUrl}/reset-password/${resetToken}`;
        const displayName = [target.first_name, target.last_name]
          .map((s) => String(s || '').trim())
          .filter(Boolean)
          .join(' ');
        await sendPlatformWelcomeEmail(
          String(target.email).trim(),
          displayName,
          loginUrl,
          setPasswordUrl,
          org.name,
          { brand: EMAIL_BRAND_RHYTHM_ENGINE }
        );
        welcomeEmailSent = true;
      } catch (e) {
        console.error('Client org resend welcome email failed:', e);
      }
      auditFromRequest(req)({
        action: AUDIT_ACTIONS.USER_INVITE_RESEND,
        targetType: 'user',
        targetId: target.id,
        targetOrganizationId: org.id,
        metadata: { welcomeEmailSent },
      });
      res.json({ welcomeEmailSent });
    }
  );

  router.get('/organizations/:id', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    let licenseConfig = null;
    if (org.kind === 'licensee') {
      licenseConfig = await LicenseConfig.publicForOrganization(org.id);
    } else if (org.kind === 'client' && org.parent_organization_id) {
      // A downstream client's licence (limits, quota) lives on the
      // Practitioner it's provisioned under. Its Rhythm Engine contract
      // dates (which drive Pre/Post) are its own, stored on the client;
      // until they're set it falls back to the Practitioner's dates.
      const parentLicensee = await getParentLicenseeForClient(org);
      if (parentLicensee) {
        licenseConfig = await LicenseConfig.publicForOrganization(parentLicensee.id);
        const own = clientContractDatesFromSettings(org.settings);
        if (licenseConfig && own) {
          licenseConfig = { ...licenseConfig, contractStart: own.start, contractEnd: own.end };
        }
      }
    } else if (org.kind === 'client' && !org.parent_organization_id) {
      // A standalone "Enterprise" client carries its own licence directly —
      // null here just means it's a plain client with no Rhythm Engine
      // licence at all.
      licenseConfig = await LicenseConfig.publicForOrganization(org.id);
    }
    res.json({ organization: org, licenseConfig });
  });

  // Rhythm Engine contract dates (drive the Pre and Post checkpoints).
  // - Client under a Practitioner: stored on the client itself, so each
  //   client has its own dates. Editable by Outlier admins and by the
  //   parent Practitioner's admins.
  // - Standalone client or Practitioner: the licence contract dates,
  //   Outlier admins only (same as the Licence panel).
  router.patch('/organizations/:id/contract-dates', requirePlatformAdminRole, async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const parsed = parseContractDatesBody(req.body || {});
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const { start, end } = parsed;

    const parentLicensee = org.kind === 'client' && org.parent_organization_id
      ? await getParentLicenseeForClient(org)
      : null;
    if (parentLicensee) {
      const before = clientContractDatesFromSettings(org.settings);
      await Organization.updateOrganizationSettings(org.id, {
        rhythmEngineContract: { start, end },
      });
      auditFromRequest(req)({
        action: AUDIT_ACTIONS.ORG_UPDATE,
        targetType: 'organization',
        targetId: org.id,
        targetOrganizationId: org.id,
        metadata: {
          settingsKeys: ['rhythmEngineContract'],
          fieldChanges: {
            contractStart: { from: before?.start ?? null, to: start },
            contractEnd: { from: before?.end ?? null, to: end },
          },
        },
      });
      return res.json({ contractStart: start, contractEnd: end });
    }

    if (req.workspaceOrganization?.kind !== 'platform') {
      return res.status(403).json({ error: 'Only Outlier admins can change this licence\'s contract dates' });
    }
    const existing = await LicenseConfig.getForOrganization(org.id);
    if (!existing) {
      return res.status(400).json({
        error: 'This client has no Rhythm Engine licence yet. Set up its licence in Settings first.',
      });
    }
    const updated = await LicenseConfig.updateForOrganization(org.id, { contractStart: start, contractEnd: end });
    auditFromRequest(req)({
      action: AUDIT_ACTIONS.LICENCE_CONFIG_UPDATE,
      targetType: 'licence_config',
      targetId: org.id,
      targetOrganizationId: org.id,
      metadata: { patchedFields: ['contractStart', 'contractEnd'] },
    });
    return res.json({ contractStart: updated?.contract_start ?? start, contractEnd: updated?.contract_end ?? end });
  });

  router.patch('/organizations/:id/licence-config', requirePlatformAdminRole, async (req, res) => {
    if (req.workspaceOrganization?.kind !== 'platform') {
      return res.status(403).json({ error: 'Only platform admins can edit licence configuration' });
    }
    const org = await Organization.getOrganization(req.params.id);
    const isStandaloneEnterpriseClient = org && org.kind === 'client' && !org.parent_organization_id;
    if (!org || (org.kind !== 'licensee' && !isStandaloneEnterpriseClient)) {
      return res.status(404).json({ error: 'Organization not found or not eligible for a Rhythm Engine licence' });
    }
    const body = req.body || {};
    const patch = {};
    const allowed = [
      'licenseTier',
      'status',
      'contractStart',
      'contractEnd',
      'assessmentsIncluded',
      'assessmentsConsumed',
      'respondentCapPerAssessment',
      'respondentPool',
      'adminUserLimit',
      'notes',
      'brandDisplayName',
      'brandPrimaryColor',
      'brandUseForDownstream',
    ];
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(body, key)) patch[key] = body[key];
    }
    if (patch.brandPrimaryColor != null && patch.brandPrimaryColor !== '') {
      const trimmed = String(patch.brandPrimaryColor).trim();
      if (!/^#[0-9a-f]{6}$/i.test(trimmed)) {
        return res.status(400).json({
          error: 'brandPrimaryColor must be a 6-digit hex colour like #0066cc',
        });
      }
      patch.brandPrimaryColor = trimmed;
    } else if (patch.brandPrimaryColor === '') {
      patch.brandPrimaryColor = null;
    }
    if (patch.brandDisplayName != null) {
      const trimmed = String(patch.brandDisplayName).trim();
      patch.brandDisplayName = trimmed === '' ? null : trimmed.slice(0, 120);
    }
    if (patch.brandUseForDownstream != null) {
      patch.brandUseForDownstream = Boolean(patch.brandUseForDownstream);
    }
    const existingConfigRow = await LicenseConfig.getForOrganization(org.id);
    const tierDecision = LicenseConfig.resolveLicenceTierForSave({
      orgKind: org.kind,
      hasExistingRow: Boolean(existingConfigRow),
      existingTier: existingConfigRow?.licence_tier ?? null,
      requestedTier: patch.licenseTier,
    });
    if (tierDecision.error) {
      return res.status(400).json({ error: tierDecision.error });
    }
    // Licence type is fixed after creation: an unchanged tier echoed back by
    // the form is dropped so it never registers as an edit.
    if (existingConfigRow) delete patch.licenseTier;
    if (patch.status && !LicenseConfig.LICENSE_STATUSES.includes(patch.status)) {
      return res.status(400).json({
        error: `status must be one of: ${LicenseConfig.LICENSE_STATUSES.join(', ')}`,
      });
    }
    if (patch.adminUserLimit != null) {
      const n = Number.parseInt(String(patch.adminUserLimit), 10);
      if (!Number.isInteger(n) || n < 1) {
        return res.status(400).json({ error: 'adminUserLimit must be a positive integer' });
      }
      patch.adminUserLimit = n;
    }
    if (patch.assessmentsIncluded != null) {
      const n = Number.parseInt(String(patch.assessmentsIncluded), 10);
      if (!Number.isInteger(n) || n < 0) {
        return res.status(400).json({ error: 'assessmentsIncluded must be a non-negative integer' });
      }
      patch.assessmentsIncluded = n;
    }
    if (patch.assessmentsConsumed != null) {
      const n = Number.parseInt(String(patch.assessmentsConsumed), 10);
      if (!Number.isInteger(n) || n < 0) {
        return res.status(400).json({ error: 'assessmentsConsumed must be a non-negative integer' });
      }
      patch.assessmentsConsumed = n;
    }
    if (patch.respondentCapPerAssessment != null && patch.respondentCapPerAssessment !== '') {
      const n = Number.parseInt(String(patch.respondentCapPerAssessment), 10);
      if (!Number.isInteger(n) || n < 1) {
        return res.status(400).json({
          error: 'respondentCapPerAssessment must be a positive integer or null',
        });
      }
      patch.respondentCapPerAssessment = n;
    } else if (patch.respondentCapPerAssessment === '') {
      patch.respondentCapPerAssessment = null;
    }
    if (patch.respondentPool != null && patch.respondentPool !== '') {
      const n = Number.parseInt(String(patch.respondentPool), 10);
      if (!Number.isInteger(n) || n < 1) {
        return res.status(400).json({ error: 'respondentPool must be a positive integer or null' });
      }
      patch.respondentPool = n;
    } else if (patch.respondentPool === '') {
      patch.respondentPool = null;
    }
    if (patch.licenseTier != null && patch.licenseTier !== '') {
      patch.licenseTier = LicenseConfig.normaliseLicenceTier(patch.licenseTier);
    }
    // Ensure a row exists, created at the explicitly chosen tier (never a
    // silent Practitioner default for a client org).
    if (tierDecision.createTier) {
      await LicenseConfig.createDefaultForLicensee(org.id, { tier: tierDecision.createTier });
    }
    const beforeConfigRow = await LicenseConfig.getForOrganization(org.id);
    const updated = await LicenseConfig.updateForOrganization(org.id, patch);
    const fieldChanges = diffFields(
      LicenseConfig.publicLicenseConfig(beforeConfigRow) || {},
      LicenseConfig.publicLicenseConfig(updated) || {},
      Object.keys(patch)
    );
    const auditRow = await auditFromRequest(req)({
      action: AUDIT_ACTIONS.LICENCE_CONFIG_UPDATE,
      targetType: 'licence_config',
      targetId: org.id,
      targetOrganizationId: org.id,
      metadata: { patchedFields: Object.keys(patch), fieldChanges },
    });
    if (Object.keys(fieldChanges).length > 0) {
      await EntityFieldHistory.recordFieldChanges({
        organizationId: org.id,
        entityType: 'licence_config',
        entityId: org.id,
        changes: fieldChanges,
        changedBy: req.user?.id || null,
        auditEventId: auditRow?.id || null,
      });
    }
    // Portal access and licence tier used to be two independently-set
    // values for a standalone Enterprise client, so moving a client
    // between Enterprise licence sizes (or off Enterprise entirely) never
    // touched their self-service portal access — an admin had to remember
    // to go flip the separate Portal access control too. Keep them merged:
    // any Enterprise-family tier carries Enterprise portal access with it,
    // and the Guided tier keeps (or returns) the client on the Guided portal.
    // Meaningless for licensee orgs (their own admins aren't gated by this
    // flag), so scoped strictly to the standalone Enterprise client case.
    if (isStandaloneEnterpriseClient && patch.licenseTier) {
      const desiredPortalTier = patch.licenseTier.startsWith('enterprise') ? 'enterprise' : 'standard';
      if (clientPortalTierFromOrganizationSettings(org.settings) !== desiredPortalTier) {
        const updatedOrg = await Organization.updateOrganizationSettings(org.id, {
          clientPortalTier: desiredPortalTier,
        });
        if (updatedOrg) {
          const orgFieldChanges = diffFields(org, updatedOrg, ['settings.clientPortalTier']);
          if (Object.keys(orgFieldChanges).length > 0) {
            await EntityFieldHistory.recordFieldChanges({
              organizationId: org.id,
              entityType: 'organization',
              entityId: org.id,
              changes: orgFieldChanges,
              changedBy: req.user?.id || null,
              auditEventId: auditRow?.id || null,
            });
          }
        }
      }
    }
    res.json({ licenseConfig: LicenseConfig.publicLicenseConfig(updated) });
  });

  // INF-03: audit feed scoped to a single org. Platform admins can read
  // any org; licensee admins can read their own org and any owned
  // downstream client. Returns the latest events newest-first, suitable
  // for a "Recent activity" panel.
  router.get('/organizations/:id/audit-events', async (req, res, next) => {
    try {
      const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
      if (!org) return res.status(404).json({ error: 'Organization not found' });
      const limit = Number.parseInt(req.query?.limit, 10) || 50;
      const action = String(req.query?.action || '').trim() || null;
      const rows = await listRecentAuditEvents({
        organizationId: org.id,
        limit,
        action,
        // Login attempts aren't a change anyone needs to review here (they
        // still feed the licensee "last login" health metric, which reads
        // audit_events directly) — surfacing every login/MFA prompt buried
        // real activity, especially for admins who sign in several times a
        // day.
        excludeActions: action ? null : ['auth.login'],
      });
      // Attach still-live (not yet reverted) entity_field_history linkage so
      // the frontend can render an "Undo" affordance without a second
      // lookup per event.
      const historyRows = await EntityFieldHistory.listHistoryForOrganization(org.id, {
        limit: Math.max(limit, 100),
      });
      const revertibleByAuditEventId = new Map();
      // D-022: reverting a field wrote a fresh audit event for the revert
      // itself but gave the frontend no way to mark the *original* event as
      // undone, so that entry looked identical whether or not someone had
      // acted on it -- the only visible change was a brand new row appearing
      // at the top of the feed, easy to miss and easy to mistake for an
      // unrelated action.
      const revertedByAuditEventId = new Map();
      for (const h of historyRows) {
        if (!h.audit_event_id) continue;
        if (h.reverted_at) {
          const list = revertedByAuditEventId.get(h.audit_event_id) || [];
          list.push({ id: h.id, fieldName: h.field_name, revertedAt: h.reverted_at });
          revertedByAuditEventId.set(h.audit_event_id, list);
        } else {
          const list = revertibleByAuditEventId.get(h.audit_event_id) || [];
          list.push({ id: h.id, fieldName: h.field_name });
          revertibleByAuditEventId.set(h.audit_event_id, list);
        }
      }
      // Read-only "who did this" label. publicAuditEvent already carries
      // actorUserId, but that's a bare UUID — nothing rendered it, so every
      // change in the feed looked anonymous. Resolved here rather than in
      // publicAuditEvent itself, since that's a pure formatter with no DB
      // access; batched per request instead of per row.
      const actorIds = [...new Set(rows.map((row) => row.actor_user_id).filter(Boolean))];
      const actors = await Promise.all(actorIds.map((id) => User.findUserById(id)));
      const actorLabelById = new Map(
        actors.filter(Boolean).map((u) => [String(u.id), actorDisplayLabel(u)])
      );
      const events = rows.map((row) => {
        const pub = publicAuditEvent(row);
        const revertibleFields = revertibleByAuditEventId.get(row.id);
        if (revertibleFields) pub.revertibleFields = revertibleFields;
        const revertedFields = revertedByAuditEventId.get(row.id);
        if (revertedFields) pub.revertedFields = revertedFields;
        if (pub.actorUserId) pub.actorLabel = actorLabelById.get(String(pub.actorUserId)) || null;
        return pub;
      });
      res.json({ events });
    } catch (error) {
      next(error);
    }
  });

  const ORG_FIELD_HISTORY_TO_UPDATE_KEY = {
    name: 'name',
    client_status: 'clientStatus',
    relationship_status: 'relationshipStatus',
  };

  // Staff-only field-level revert: writes a history row's old_value back
  // through the same model function that produced it, so the revert itself
  // re-diffs and creates a fresh audit event + history row (never mutates
  // history in place beyond the reverted_at/reverted_by lifecycle stamp).
  router.post(
    '/organizations/:id/field-history/:historyId/revert',
    requirePlatformAdminRole,
    async (req, res, next) => {
      try {
        // Field-level revert is platform-staff-only — these fields carry
        // billing/contract weight — unlike requirePlatformAdminRole alone,
        // which licensee admins also satisfy (see the licence-config PATCH
        // route above for the same extra check).
        if (req.workspaceOrganization?.kind !== 'platform') {
          return res.status(403).json({ error: 'Only platform admins can revert this field' });
        }
        const org = await Organization.getOrganization(req.params.id);
        if (!org) return res.status(404).json({ error: 'Organization not found' });
        const historyRow = await EntityFieldHistory.getHistoryById(req.params.historyId);
        if (!historyRow || String(historyRow.organization_id) !== String(org.id)) {
          return res.status(404).json({ error: 'History entry not found' });
        }
        if (historyRow.reverted_at) {
          return res.status(409).json({ error: 'This change was already reverted' });
        }
        const fieldName = historyRow.field_name;
        const oldValue = historyRow.old_value ?? null;
        let updatedEntityId;
        let fieldChanges;
        let auditRow;

        if (historyRow.entity_type === 'organization') {
          const beforeOrg = await Organization.getOrganization(org.id);
          let updated;
          if (fieldName.startsWith('settings.')) {
            const key = fieldName.slice('settings.'.length);
            if (key === 'clientPortalTier') {
              const licence = await LicenseConfig.getForOrganization(org.id);
              if (LicenseConfig.portalTierForLicenceTier(licence?.licence_tier)) {
                return res.status(400).json({
                  error: 'Portal access follows this client\'s licence type, which cannot be changed.',
                });
              }
            }
            updated = await Organization.updateOrganizationClient(org.id, { settings: { [key]: oldValue } });
          } else if (ORG_FIELD_HISTORY_TO_UPDATE_KEY[fieldName]) {
            updated = await Organization.updateOrganizationClient(org.id, {
              [ORG_FIELD_HISTORY_TO_UPDATE_KEY[fieldName]]: oldValue,
            });
          } else {
            return res.status(400).json({ error: 'This field cannot be reverted' });
          }
          if (!updated) return res.status(500).json({ error: 'Revert failed' });
          updatedEntityId = updated.id;
          fieldChanges = diffFields(beforeOrg, updated, [fieldName]);
          auditRow = await auditFromRequest(req)({
            action: AUDIT_ACTIONS.ENTITY_FIELD_REVERT,
            targetType: 'organization',
            targetId: updated.id,
            targetOrganizationId: updated.id,
            metadata: { fieldName, fieldChanges, revertOfId: historyRow.id },
          });
        } else if (historyRow.entity_type === 'licence_config') {
          if (fieldName === 'licenseTier') {
            return res.status(400).json({ error: LicenseConfig.LICENCE_TYPE_LOCKED_ERROR });
          }
          if (
            org.kind === 'client'
            && fieldName === 'licenseTier'
            && !LicenseConfig.tierAllowedForOrgKind(org.kind, oldValue)
          ) {
            return res.status(400).json({
              error: 'This revert would put a client organisation on a Practitioner licence. Use a Guided or Enterprise licence instead.',
            });
          }
          // History can hold a retired Enterprise size; map it onto the
          // single Enterprise tier before restoring it.
          const revertValue = fieldName === 'licenseTier'
            ? LicenseConfig.normaliseLicenceTier(oldValue)
            : oldValue;
          await LicenseConfig.createDefaultForLicensee(org.id, {
            tier: LicenseConfig.defaultTierForOrgKind(org.kind, {
              portalTier: clientPortalTierFromOrganizationSettings(org.settings),
            }),
          });
          const beforeConfigRow = await LicenseConfig.getForOrganization(org.id);
          const updated = await LicenseConfig.updateForOrganization(org.id, { [fieldName]: revertValue });
          updatedEntityId = org.id;
          fieldChanges = diffFields(
            LicenseConfig.publicLicenseConfig(beforeConfigRow) || {},
            LicenseConfig.publicLicenseConfig(updated) || {},
            [fieldName]
          );
          auditRow = await auditFromRequest(req)({
            action: AUDIT_ACTIONS.ENTITY_FIELD_REVERT,
            targetType: 'licence_config',
            targetId: org.id,
            targetOrganizationId: org.id,
            metadata: { fieldName, fieldChanges, revertOfId: historyRow.id },
          });
        } else {
          return res.status(400).json({ error: 'Unsupported entity type' });
        }

        if (Object.keys(fieldChanges).length > 0) {
          await EntityFieldHistory.recordFieldChanges({
            organizationId: org.id,
            entityType: historyRow.entity_type,
            entityId: updatedEntityId,
            changes: fieldChanges,
            changedBy: req.user?.id || null,
            auditEventId: auditRow?.id || null,
            revertOfId: historyRow.id,
          });
        }
        await EntityFieldHistory.markReverted(historyRow.id, req.user?.id || null);
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );

  // Static prospect record captured at promotion time — see
  // services/prospectSnapshot.js. Separate from the live audit-events feed
  // above, which keeps growing after promotion.
  router.get('/organizations/:id/prospect-snapshot.csv', async (req, res, next) => {
    try {
      const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
      if (!org) return res.status(404).json({ error: 'Organization not found' });
      if (!org.prospect_snapshot) return res.status(404).json({ error: 'No prospect snapshot for this organization' });
      const csv = prospectSnapshotToCsv(org.prospect_snapshot);
      const safeName = String(org.name || 'client').replace(/[^a-zA-Z0-9-]+/g, '-');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Cache-Control', 'private, no-cache');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}-prospect-history.csv"`);
      res.status(200).send(csv);
    } catch (error) {
      next(error);
    }
  });

  // INF-11: platform admins can fire the expiry-warning sweep on demand
  // (e.g. after manually adjusting a contract end). The cron path uses
  // the same underlying service.
  router.post('/licence-expiry-sweep', expirySweepManualLimiter, requirePlatformAdminRole, async (req, res, next) => {
    if (req.workspaceOrganization?.kind !== 'platform') {
      return res.status(403).json({ error: 'Only platform admins can run the licence expiry sweep' });
    }
    try {
      const dryRun = String(req.query?.dryRun || '').toLowerCase() === 'true';
      const result = await runLicenseExpirySweep({ dryRun });
      auditFromRequest(req)({
        action: AUDIT_ACTIONS.LICENCE_EXPIRY_SWEEP,
        targetType: 'licence_expiry_sweep',
        metadata: {
          dryRun,
          notificationsSent: result.notificationsSent,
          notificationsSkipped: result.notificationsSkipped,
          errors: result.errors?.length || 0,
        },
      });
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  // SUP-01 read-only impersonation. Works for both licensee and client
  // orgs — the frontend currently only surfaces the trigger button for
  // licensees plus (as of the admin "impersonate a client" feature)
  // clients, but the endpoint itself has never been org-kind-specific.
  // Mints a short-lived JWT that authenticates as the target org's first
  // active admin but with a `supportImpersonation` flag, so requireAuth's
  // write guard (middleware/auth.js) refuses any non-GET/HEAD/OPTIONS
  // request no matter which router handles it. Audit-logged at mint time
  // so we can always prove who looked at what.
  router.post('/organizations/:id/support-impersonate', requirePlatformAdminRole, async (req, res, next) => {
    if (req.workspaceOrganization?.kind !== 'platform') {
      return res.status(403).json({ error: 'Only platform admins can impersonate' });
    }
    try {
      const org = await Organization.getOrganization(req.params.id);
      if (!org || (org.kind !== 'licensee' && org.kind !== 'client')) {
        return res.status(404).json({ error: 'Organization not found' });
      }
      const admins = await User.listUsersForOrg(org.id, { role: 'admin' });
      const target = (admins || []).find((u) => !u.deactivated_at && u.login_enabled !== false);
      if (!target) {
        return res.status(409).json({
          error: 'No active admin user to impersonate. Create one, or have an existing admin invite one first.',
        });
      }
      // Short window — long enough to investigate, too short to forget
      // about. Treat the token like a one-shot session.
      const token = signToken({
        sub: target.id,
        role: target.role,
        organizationId: target.organization_id,
        organizationKind: org.kind,
        supportImpersonation: true,
        supportActorUserId: req.user.id,
        supportTargetOrgId: org.id,
      }, { expiresIn: '30m' });
      auditFromRequest(req)({
        action: AUDIT_ACTIONS.SUPPORT_IMPERSONATE_BEGIN,
        targetType: 'organization',
        targetId: org.id,
        targetOrganizationId: org.id,
        metadata: { impersonatedUserId: target.id, impersonatedUserEmail: target.email },
      });
      res.json({
        token,
        impersonatedUser: { id: target.id, email: target.email, role: target.role },
        organization: { id: org.id, name: org.name, kind: org.kind },
        warning: 'Read-only session. Writes will return 403.',
      });
    } catch (error) {
      next(error);
    }
  });

  // DAT-03 off-board lifecycle. The schedule endpoint suspends the
  // licence immediately and stamps a purge_after date (default 30 days
  // grace). The nightly privacy-maintenance job actually deletes.
  // Cancellation is allowed at any point before purge.
  router.post('/organizations/:id/offboard', offboardLimiter, requirePlatformAdminRole, async (req, res, next) => {
    if (req.workspaceOrganization?.kind !== 'platform') {
      return res.status(403).json({ error: 'Only platform admins can off-board licensees' });
    }
    try {
      const org = await Organization.getOrganization(req.params.id);
      if (!org || org.kind !== 'licensee') {
        return res.status(404).json({ error: 'Licensee not found' });
      }
      const reason = req.body?.reason ? String(req.body.reason).slice(0, 500) : null;
      const graceDays = Number.parseInt(req.body?.graceDays, 10);
      // Make sure a row exists so the UPDATE actually returns a row.
      await LicenseConfig.createDefaultForLicensee(org.id);
      const updated = await LicenseConfig.scheduleOffboard(org.id, {
        reason,
        requestedBy: req.user?.id || null,
        graceDays: Number.isFinite(graceDays) ? graceDays : 30,
      });
      auditFromRequest(req)({
        action: AUDIT_ACTIONS.LICENSEE_OFFBOARD_REQUEST,
        targetType: 'organization',
        targetId: org.id,
        targetOrganizationId: org.id,
        metadata: { reason, purgeAfter: updated?.purge_after, graceDays },
      });
      res.json({ licenseConfig: LicenseConfig.publicLicenseConfig(updated) });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/organizations/:id/offboard', offboardLimiter, requirePlatformAdminRole, async (req, res, next) => {
    if (req.workspaceOrganization?.kind !== 'platform') {
      return res.status(403).json({ error: 'Only platform admins can cancel off-board' });
    }
    try {
      const org = await Organization.getOrganization(req.params.id);
      if (!org || org.kind !== 'licensee') {
        return res.status(404).json({ error: 'Licensee not found' });
      }
      const updated = await LicenseConfig.cancelScheduledOffboard(org.id);
      auditFromRequest(req)({
        action: AUDIT_ACTIONS.LICENSEE_OFFBOARD_CANCEL,
        targetType: 'organization',
        targetId: org.id,
        targetOrganizationId: org.id,
      });
      res.json({ licenseConfig: LicenseConfig.publicLicenseConfig(updated) });
    } catch (error) {
      next(error);
    }
  });

  // DAT-02 portability bundle for a licensee. Platform admins only;
  // returns a single JSON document with org / users / downstream
  // clients / ledger / audit (see licenseeDataExport.js for what's in
  // and out). Licensee admins can also pull their own bundle (used by
  // the off-board flow's "download before deletion" affordance).
  router.get('/organizations/:id/data-export', dataExportLimiter, async (req, res, next) => {
    try {
      const requesterOrg = req.workspaceOrganization;
      const targetOrgId = req.params.id;
      const isPlatformAdmin = requesterOrg?.kind === 'platform' && req.user?.role === 'admin';
      const isOwnLicensee = requesterOrg?.kind === 'licensee' && requesterOrg.id === targetOrgId;
      if (!isPlatformAdmin && !isOwnLicensee) {
        return res.status(403).json({ error: 'Not allowed to export this organisation' });
      }
      const { buildLicenseeDataExport } = await import('../../services/licenseeDataExport.js');
      const bundle = await buildLicenseeDataExport(targetOrgId);
      if (!bundle) return res.status(404).json({ error: 'Licensee not found' });
      auditFromRequest(req)({
        action: AUDIT_ACTIONS.LICENSEE_DATA_EXPORT_DOWNLOAD,
        targetType: 'organization',
        targetId: targetOrgId,
        targetOrganizationId: targetOrgId,
        metadata: { counts: bundle.counts },
      });
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'private, no-cache');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="licensee-export-${targetOrgId}.json"`
      );
      res.status(200).send(JSON.stringify(bundle, null, 2));
    } catch (error) {
      next(error);
    }
  });

  // Phase 2 support analytics: per-licensee operational health, plus a
  // bulk variant for the platform-clients page so we don't N+1.
  router.get('/licensee-health', requirePlatformAdminRole, async (req, res, next) => {
    if (req.workspaceOrganization?.kind !== 'platform') {
      return res.status(403).json({ error: 'Only platform admins can read licensee health' });
    }
    try {
      const { getLicenseeHealthSnapshot } = await import('../../services/licenseeHealth.js');
      const items = await getLicenseeHealthSnapshot();
      res.json({ licensees: items });
    } catch (error) {
      next(error);
    }
  });

  router.get('/organizations/:id/licensee-health', requirePlatformAdminRole, async (req, res, next) => {
    if (req.workspaceOrganization?.kind !== 'platform') {
      return res.status(403).json({ error: 'Only platform admins can read licensee health' });
    }
    try {
      const { getLicenseeHealthForOrg } = await import('../../services/licenseeHealth.js');
      const snapshot = await getLicenseeHealthForOrg(req.params.id);
      if (!snapshot) return res.status(404).json({ error: 'Organization not found' });
      res.json({ licensee: snapshot });
    } catch (error) {
      next(error);
    }
  });

  // Phase 2 reconciliation: month-end CSV download for a single
  // licensee. Manual platform-admin trigger; the cron path lives in
  // /api/internal and uses the same builder.
  router.get('/organizations/:id/reconciliation.csv', requirePlatformAdminRole, async (req, res, next) => {
    if (req.workspaceOrganization?.kind !== 'platform') {
      return res.status(403).json({ error: 'Only platform admins can download reconciliation' });
    }
    try {
      const monthIso = String(req.query?.month || '').trim()
        || (await import('../../services/assessmentReconciliation.js')).previousCompletedMonthIso();
      const { buildMonthlyReconciliation } = await import('../../services/assessmentReconciliation.js');
      const report = await buildMonthlyReconciliation(req.params.id, monthIso);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Cache-Control', 'private, no-cache');
      res.setHeader('Content-Disposition', `attachment; filename="${report.filename}"`);
      res.setHeader('X-Reconciliation-Net-Charged', String(report.summary.netCharged));
      res.setHeader('X-Reconciliation-Event-Count', String(report.summary.eventCount));
      res.setHeader('X-Reconciliation-Distinct-Clients', String(report.summary.distinctClients));
      res.status(200).send(report.csv);
    } catch (error) {
      if (/^month must be|^month out of range|^Not a licensee/.test(String(error?.message || ''))) {
        return res.status(400).json({ error: error.message });
      }
      next(error);
    }
  });

  // Practitioner licence usage: pooled totals against the limits and a
  // per-sub-licence breakdown. A Practitioner's own admins read their
  // licence here; Outlier admins read any Practitioner's.
  router.get('/licence-usage', async (req, res, next) => {
    const requesterOrg = req.workspaceOrganization;
    if (requesterOrg?.kind !== 'licensee' || req.user?.role !== 'admin') {
      return res.status(403).json({ error: 'Only Practitioner admins can view their licence usage' });
    }
    try {
      const usage = await getPractitionerLicenceUsage(requesterOrg.id);
      if (!usage) return res.status(404).json({ error: 'Licence not found' });
      res.json({ usage });
    } catch (error) {
      next(error);
    }
  });

  router.get('/organizations/:id/licence-usage', requirePlatformAdminRole, async (req, res, next) => {
    if (req.workspaceOrganization?.kind !== 'platform') {
      return res.status(403).json({ error: 'Only platform admins can view another organisation\'s licence usage' });
    }
    try {
      const usage = await getPractitionerLicenceUsage(req.params.id);
      if (!usage) return res.status(404).json({ error: 'Practitioner not found' });
      res.json({ usage });
    } catch (error) {
      next(error);
    }
  });

  // INF-04: ledger of "assessment opened" events for a licensee. Platform
  // admins use this to audit consumption and reconcile top-ups / refunds.
  router.get('/organizations/:id/assessment-consumption', requirePlatformAdminRole, async (req, res) => {
    if (req.workspaceOrganization?.kind !== 'platform') {
      return res.status(403).json({ error: 'Only platform admins can view assessment consumption' });
    }
    const org = await Organization.getOrganization(req.params.id);
    const isStandaloneEnterpriseClient = org && org.kind === 'client' && !org.parent_organization_id;
    if (!org || (org.kind !== 'licensee' && !isStandaloneEnterpriseClient)) {
      return res.status(404).json({ error: 'Organization not found or not eligible for a Rhythm Engine licence' });
    }
    const events = await AssessmentConsumptionEvent.listForLicensee(org.id, { limit: 200 });
    res.json({
      events: events.map(AssessmentConsumptionEvent.publicEvent),
      licenseConfig: await LicenseConfig.publicForOrganization(org.id),
    });
  });

  // ── Event mode (temporary per-client presentation layer) ──────────────
  router.get('/organizations/:id/event-mode', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    res.json({ eventMode: adminEventModePayload(org) });
  });

  // Platform staff only (not Practitioner or Enterprise client admins): the
  // toggle changes what a client's respondents and stakeholders see.
  router.put('/organizations/:id/event-mode', async (req, res) => {
    if (req.user?.organizationKind !== 'platform') {
      return res.status(403).json({ error: 'Only platform staff can change Event mode.' });
    }
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const result = validateEventModeInput(req.body || {}, org.settings?.eventMode);
    if (result.errors) return res.status(400).json({ error: result.errors.join(' '), errors: result.errors });
    const updated = await Organization.updateOrganizationSettings(org.id, { eventMode: result.value });
    auditFromRequest(req)({
      action: AUDIT_ACTIONS.ORG_EVENT_MODE_UPDATE,
      targetType: 'organization',
      targetId: org.id,
      targetOrganizationId: org.id,
      metadata: { enabled: result.value.enabled },
    });
    res.json({ eventMode: adminEventModePayload(updated || org) });
  });

  // ── Small-organisation minimum group size (Outlier admins only) ─────
  router.get('/organizations/:id/small-org-minimum', async (req, res) => {
    if (req.user?.organizationKind !== 'platform') return res.status(404).json({ error: 'Not found' });
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    res.json({ smallOrgMinimum: smallOrgMinimumPayload(org) });
  });

  router.put('/organizations/:id/small-org-minimum', async (req, res) => {
    if (req.user?.organizationKind !== 'platform' || req.user?.role !== 'admin') {
      return res.status(403).json({ error: 'Only Outlier admins can change the minimum group size.' });
    }
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org || org.kind !== 'client') return res.status(404).json({ error: 'Organization not found' });
    if (typeof req.body?.enabled !== 'boolean') {
      return res.status(400).json({ error: 'enabled must be true or false' });
    }
    const current = smallOrgMinimumPayload(org);
    const next = req.body.enabled
      ? { enabled: true, enabledAt: current.enabled && current.enabledAt ? current.enabledAt : new Date().toISOString() }
      : { enabled: false, enabledAt: null };
    const updated = await Organization.updateOrganizationSettings(org.id, { smallOrgMinimum: next });
    auditFromRequest(req)({
      action: AUDIT_ACTIONS.ORG_SMALL_ORG_MINIMUM_UPDATE,
      targetType: 'organization',
      targetId: org.id,
      targetOrganizationId: org.id,
      metadata: { enabled: next.enabled },
    });
    res.json({ smallOrgMinimum: smallOrgMinimumPayload(updated || org) });
  });

  router.get('/organizations/:id/logo', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org || !org.company_logo_filename) return res.status(404).end();
    await sendOrgLogoFileOr404(res, org.company_logo_filename);
  });

  router.post('/organizations/:id/user-import-template', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const body = req.body || {};
    if (!Array.isArray(body.groupLevelLabels)) {
      return res.status(400).json({ error: 'groupLevelLabels must be an array' });
    }
    const labels = body.groupLevelLabels
      .slice(0, 5)
      .map((label) => String(label ?? '').trim());
    if (labels.length === 0 || labels.some((label) => !label)) {
      return res.status(400).json({ error: 'groupLevelLabels must contain 1-5 non-empty labels' });
    }
    if (Object.prototype.hasOwnProperty.call(body, 'groupLevels')) {
      const parsed = Number.parseInt(String(body.groupLevels), 10);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 5) {
        return res.status(400).json({ error: 'groupLevels must be an integer from 1 to 5' });
      }
      if (parsed !== labels.length) {
        return res.status(400).json({ error: 'groupLevelLabels length must match groupLevels' });
      }
    }
    const csv = buildClientUserImportTemplateCsv(labels);
    const safeOrgId = String(req.params.id || '').replace(/[^a-zA-Z0-9-]/g, '');
    const filename = `client-${safeOrgId || 'org'}-user-import-template.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.status(200).send(csv);
  });

  router.post('/organizations/:id/logo', brandUploadLimiter, handleOrgLogoPlatformUpload, async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }
    const ext = extensionForUpload(req.file);
    const base = `org-${org.id}${ext || '.png'}`;
    try {
      if (org.company_logo_filename && org.company_logo_filename !== base) {
        try {
          await fs.promises.unlink(orgLogoFilePath(org.company_logo_filename));
          await forgetOrgLogo(org.company_logo_filename);
        } catch {
          /* ignore */
        }
      }
      await fs.promises.writeFile(orgLogoFilePath(base), req.file.buffer);
      await mirrorOrgLogo(base, req.file.buffer);
      const updated = await Organization.setCompanyLogoFilename(org.id, base);
      auditFromRequest(req)({
        action: AUDIT_ACTIONS.ORG_LOGO_UPLOAD,
        targetType: 'organization',
        targetId: org.id,
        targetOrganizationId: org.id,
        metadata: { filename: base },
      });
      res.json({ organization: updated });
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: 'Could not save logo' });
    }
  });

  router.delete('/organizations/:id/logo', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const prev = await Organization.clearCompanyLogoFilename(req.params.id);
    if (prev) {
      try {
        await fs.promises.unlink(orgLogoFilePath(prev));
        await forgetOrgLogo(prev);
      } catch {
        /* ignore */
      }
    }
    const updated = await Organization.getOrganization(req.params.id);
    auditFromRequest(req)({
      action: AUDIT_ACTIONS.ORG_LOGO_DELETE,
      targetType: 'organization',
      targetId: org.id,
      targetOrganizationId: org.id,
      metadata: { previousFilename: prev || null },
    });
    res.json({ organization: updated });
  });

  router.get('/organizations/:id/pulse-sessions', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    let sessions = await PulseSession.listSessionsForOrg(req.params.id);
    if (!sessions.some((s) => DEFAULT_PULSE_SESSION_PURPOSES.includes(s.session_purpose))) {
      try {
        await ensureDefaultPulseSessionsForOrg(req.params.id);
        sessions = await PulseSession.listSessionsForOrg(req.params.id);
      } catch (e) {
        console.error('Failed to lazy-init default pulse sessions:', e);
      }
    }
    const postTriggered = await isPostTimepointTriggered(org);
    res.json({
      sessions: sessions.map(publicPulseSessionRow),
      postTriggered,
      postTriggeredAt: org.settings?.pulsePostTriggeredAt || null,
    });
  });

  // INF-05: platform admins can raise (or clear) the respondent cap for an
  // individual pulse_session when overage is commercially agreed. The value
  // is per-session and overrides licence_config.respondent_cap_per_assessment.
  router.patch('/organizations/:id/pulse-sessions/:sessionId/respondent-cap', requirePlatformAdminRole, async (req, res) => {
    if (req.workspaceOrganization?.kind !== 'platform') {
      return res.status(403).json({ error: 'Only platform admins can override respondent caps' });
    }
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const session = await PulseSession.getSessionById(req.params.sessionId, org.id);
    if (!session) return res.status(404).json({ error: 'Session not found' });

    const raw = req.body?.respondentCapOverride;
    let nextCap = null;
    if (raw === null || raw === undefined || raw === '') {
      nextCap = null;
    } else {
      const parsed = Number.parseInt(raw, 10);
      if (!Number.isFinite(parsed) || parsed < 0) {
        return res.status(400).json({ error: 'respondentCapOverride must be null or a non-negative integer' });
      }
      nextCap = parsed;
    }
    const updated = await PulseSession.setRespondentCapOverride(session.id, org.id, nextCap);
    if (!updated) return res.status(500).json({ error: 'Could not update respondent cap' });
    auditFromRequest(req)({
      action: AUDIT_ACTIONS.PULSE_RESPONDENT_CAP_OVERRIDE,
      targetType: 'pulse_session',
      targetId: session.id,
      targetOrganizationId: org.id,
      metadata: {
        previousCap: session.respondent_cap_override ?? null,
        nextCap,
      },
    });
    res.json({ session: publicPulseSessionRow(updated) });
  });

  // Cosmetic display-date override for During checkpoints — their created_at
  // is just when the checkpoint was opened, not the real mid-engagement date
  // it represents, so this lets admins re-label them from the Rhythm Engine
  // Settings screen. Pre/Post dates come from the client's contract
  // (licence_config) and are not editable here; PulseSession.setLabelDate
  // rejects any purpose other than during_project.
  router.patch(
    '/organizations/:id/pulse-sessions/:sessionId/label-date',
    requirePlatformAdminRole,
    async (req, res) => {
      const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
      if (!org) return res.status(404).json({ error: 'Organization not found' });

      const raw = req.body?.labelDate;
      let labelDate = null;
      if (raw !== null && raw !== undefined && String(raw).trim() !== '') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(raw).trim())) {
          return res.status(400).json({ error: 'labelDate must be an ISO date (YYYY-MM-DD) or null' });
        }
        labelDate = String(raw).trim();
      }
      const updated = await PulseSession.setLabelDate(req.params.sessionId, org.id, labelDate);
      if (!updated) {
        return res.status(404).json({ error: 'Session not found or not eligible for a custom date' });
      }
      auditFromRequest(req)({
        action: AUDIT_ACTIONS.PULSE_SESSION_LABEL_DATE_UPDATE,
        targetType: 'pulse_session',
        targetId: updated.id,
        targetOrganizationId: org.id,
        metadata: { labelDate },
      });
      res.json({ session: publicPulseSessionRow(updated) });
    }
  );

  router.post('/organizations/:id/pulse-timepoints/during', requirePlatformAdminRole, async (req, res, next) => {
    try {
      const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
      if (!org) return res.status(404).json({ error: 'Organization not found' });
      const pulseError = pulseNotAvailableError(org);
      if (pulseError) return res.status(403).json({ error: pulseError });

      // INF-04: charge one assessment against the parent licensee (if any)
      // before any pulse_session insert. This is atomic via licence_config
      // conditional UPDATE so concurrent requests can't both succeed at
      // quota = N + 1.
      const meter = await consumeAssessmentForClient(org, {
        source: SOURCE_PLATFORM_DURING_CHECKPOINT,
        actorUserId: req.user?.id || null,
        metadata: { route: 'platform.during_checkpoint' },
      });
      if (meter.metered && !meter.ok) {
        return res.status(meter.status).json({
          error: meter.error,
          reason: meter.reason,
          licenseConfig: LicenseConfig.publicLicenseConfig(meter.licenseConfig),
        });
      }

      const name = createDuringPulseCheckpointName(new Date());
      let staffSession;
      let managerSession;
      try {
        [staffSession, managerSession] = await Promise.all([
          createFreshActiveDuringSession(org.id, name, 'staff'),
          createFreshActiveDuringSession(org.id, name, 'manager'),
        ]);
      } catch (error) {
        // Refund the meter charge if the underlying session inserts blew up
        // so the licensee isn't charged for a checkpoint that never opened.
        if (meter.metered && meter.ok) {
          try {
            await refundAssessmentForLicensee({
              licenseeOrganizationId: meter.licensee.id,
              clientOrganizationId: org.id,
              actorUserId: req.user?.id || null,
              metadata: {
                route: 'platform.during_checkpoint',
                reason: 'session_insert_failed',
                error: error?.code || error?.message || 'unknown',
              },
            });
          } catch (refundError) {
            console.error('Failed to refund assessment after checkpoint failure:', refundError);
          }
        }
        throw error;
      }

      await autoCarryForwardRecipientsForDuringCheckpoint(org, staffSession.id);

      auditFromRequest(req)({
        action: AUDIT_ACTIONS.PULSE_DURING_CHECKPOINT_OPEN,
        targetType: 'pulse_session',
        targetId: staffSession.id,
        targetOrganizationId: org.id,
        metadata: {
          checkpointDate: pulseSessionDateKey(staffSession),
          staffSessionId: staffSession.id,
          managerSessionId: managerSession.id,
          metered: meter.metered,
          licenseeOrganizationId: meter.licensee?.id || null,
        },
      });
      return res.status(201).json({
        checkpointDate: pulseSessionDateKey(staffSession),
        sessions: [staffSession, managerSession].map(publicPulseSessionRow),
      });
    } catch (error) {
      if (error?.code === '23505') {
        return res.status(409).json({
          error: 'An active pulse checkpoint was created concurrently. Please refresh and retry.',
        });
      }
      return next(error);
    }
  });

  // Opens the Post assessment for this client (see isPostTimepointTriggered).
  // One-way by design: once respondents can be invited to Post there is no
  // safe "un-open" that wouldn't strand links already sent.
  router.post('/organizations/:id/pulse-timepoints/post/trigger', requirePlatformAdminRole, async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const pulseError = pulseNotAvailableError(org);
    if (pulseError) return res.status(403).json({ error: pulseError });
    if (org.settings?.pulsePostTriggeredAt) {
      return res.json({ postTriggered: true, postTriggeredAt: org.settings.pulsePostTriggeredAt });
    }
    const triggeredAt = new Date().toISOString();
    const updated = await Organization.updateOrganizationSettings(org.id, { pulsePostTriggeredAt: triggeredAt });
    if (!updated) return res.status(500).json({ error: 'Could not open the Post assessment' });
    await autoCarryForwardRecipientsToPost(updated);
    auditFromRequest(req)({
      action: AUDIT_ACTIONS.PULSE_POST_TIMEPOINT_TRIGGER,
      targetType: 'organization',
      targetId: org.id,
      targetOrganizationId: org.id,
      metadata: { triggeredAt },
    });
    return res.json({ postTriggered: true, postTriggeredAt: triggeredAt });
  });

  // Toggle for autoCarryForwardRecipientsForDuringCheckpoint — lets admins
  // turn on "carry Pre's roster forward automatically" for this client;
  // defaults off, so each checkpoint's recipient list starts empty unless
  // explicitly enabled.
  router.patch(
    '/organizations/:id/pulse-timepoints/carry-forward-setting',
    requirePlatformAdminRole,
    async (req, res) => {
      const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
      if (!org) return res.status(404).json({ error: 'Organization not found' });
      const enabled = Boolean(req.body?.enabled);
      const updated = await Organization.updateOrganizationSettings(org.id, {
        pulseCarryForwardRecipients: enabled,
      });
      if (!updated) return res.status(500).json({ error: 'Could not update setting' });
      // Turned on after Post was already opened with an empty list: seed it
      // now, as the setting's description promises.
      if (enabled && updated.settings?.pulsePostTriggeredAt) await autoCarryForwardRecipientsToPost(updated);
      res.json({ pulseCarryForwardRecipients: updated.settings?.pulseCarryForwardRecipients === true });
    }
  );

  // Rhythm Engine settings: platform admins only, matching the settings
  // panel that owns During checkpoint creation/deletion. Soft-deletes the
  // selected checkpoint and its paired staff/manager session so it drops
  // out of the Point in Time selector and dashboards, without losing the
  // underlying session/response rows.
  router.delete(
    '/organizations/:id/pulse-timepoints/during/:sessionId',
    requirePlatformAdminRole,
    async (req, res) => {
      const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
      if (!org) return res.status(404).json({ error: 'Organization not found' });
      const pulseError = pulseNotAvailableError(org);
      if (pulseError) return res.status(403).json({ error: pulseError });

      const sessions = await PulseSession.listSessionsForOrg(org.id);
      const pair = pairedDuringSessionsForSelection(sessions, req.params.sessionId);
      if (pair.length === 0) {
        return res.status(404).json({ error: 'During checkpoint not found' });
      }

      const deleted = [];
      for (const session of pair) {
        const updated = await PulseSession.softDeleteDuringSession(session.id, org.id, {
          actorUserId: req.user?.id || null,
          metadata: { route: 'platform.during_checkpoint.delete' },
        });
        if (updated) deleted.push(updated);
      }
      if (deleted.length === 0) {
        return res.status(404).json({ error: 'During checkpoint not found' });
      }

      auditFromRequest(req)({
        action: AUDIT_ACTIONS.PULSE_DURING_CHECKPOINT_DELETE,
        targetType: 'pulse_session',
        targetId: req.params.sessionId,
        targetOrganizationId: org.id,
        metadata: {
          checkpointDate: pulseSessionDateKey(deleted[0]),
          deletedSessionIds: deleted.map((s) => s.id),
        },
      });
      return res.json({ deletedSessionIds: deleted.map((s) => s.id) });
    }
  );

  // Lets admins explicitly flip a During checkpoint active/inactive from
  // Settings, independent of creating a new one. Activating still closes
  // whichever other session is currently active for that audience (see
  // PulseSession.updateSessionStatus) — only one checkpoint can be "live"
  // for staff/managers to submit to at a time. Deactivating uses 'paused'
  // rather than 'closed' so it stays distinct from a permanently-retired
  // checkpoint and can be flipped back on freely. This never touches
  // licence metering — assessments are only ever consumed at checkpoint
  // creation (POST .../pulse-timepoints/during).
  router.patch(
    '/organizations/:id/pulse-timepoints/during/:sessionId/status',
    requirePlatformAdminRole,
    async (req, res) => {
      const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
      if (!org) return res.status(404).json({ error: 'Organization not found' });
      const pulseError = pulseNotAvailableError(org);
      if (pulseError) return res.status(403).json({ error: pulseError });

      const active = Boolean(req.body?.active);
      const nextStatus = active ? 'active' : 'paused';

      const sessions = await PulseSession.listSessionsForOrg(org.id);
      const pair = pairedDuringSessionsForSelection(sessions, req.params.sessionId);
      if (pair.length === 0) {
        return res.status(404).json({ error: 'During checkpoint not found' });
      }

      const updated = [];
      for (const session of pair) {
        const result = await PulseSession.updateSessionStatus(session.id, org.id, nextStatus, {
          actorUserId: req.user?.id || null,
          metadata: { route: 'platform.during_checkpoint.status', active },
        });
        if (result) updated.push(result);
      }
      if (updated.length === 0) {
        return res.status(404).json({ error: 'During checkpoint not found' });
      }

      auditFromRequest(req)({
        action: AUDIT_ACTIONS.PULSE_DURING_CHECKPOINT_STATUS_UPDATE,
        targetType: 'pulse_session',
        targetId: req.params.sessionId,
        targetOrganizationId: org.id,
        metadata: {
          active,
          checkpointDate: pulseSessionDateKey(updated[0]),
          updatedSessionIds: updated.map((s) => s.id),
        },
      });
      return res.json({ sessions: updated.map(publicPulseSessionRow) });
    }
  );

  router.get('/organizations/:id/pulse-dashboard', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });

    const requestedTimepoint = parsePulseDashboardTimepoint(req.query?.timepoint);

    const requestedDuringSessionId = String(req.query?.duringSessionId || '').trim();
    const [sessions, activeUsersByRole, inviteRows] = await Promise.all([
      PulseSession.listSessionsForOrg(req.params.id),
      User.countActiveUsersByRoleForOrg(req.params.id),
      // Excluded people (Event mode) leave every invited and response total.
      PulseLinkInvite.listInviteRowsForOrg(req.params.id, {
        timepointPhase: requestedTimepoint,
        duringSessionId: requestedDuringSessionId || null,
        includedOnly: true,
      }),
    ]);
    const pulseLinkByRole = inviteRows.reduce(
      (acc, row) => {
        if (row.survey_role === 'manager') acc.manager += 1;
        else acc.staff += 1;
        return acc;
      },
      { staff: 0, manager: 0 }
    );
    const managerOptions = inviteRows
      .filter((r) => r.survey_role === 'manager')
      .map((r) => ({
        id: r.id,
        displayName: r.display_name || '',
        email: r.email,
        groupValues: Array.isArray(r.group_level_values) ? r.group_level_values : [],
      }));
    const managerIdSet = new Set(managerOptions.map((m) => m.id));
    const requestedManagerIds = parseManagerIdsFromQuery(req.query);
    const selectedManagerIds = requestedManagerIds.filter((id) => managerIdSet.has(id));
    const selectedManagerIdSet = new Set(selectedManagerIds);
    const managerFilterActive = selectedManagerIds.length > 0;
    const includeManagerSelf = parseQueryBool(req.query?.includeManagerSelf, false);

    const requestedStage = requestedTimepoint ? normalizePulseStage(requestedTimepoint, null) : null;
    const requestedDuringDate = String(req.query?.duringDate || '').trim();
    const timepointFiltered = requestedTimepoint
      ? sessions.filter((s) => pulseSessionTimepointKind(s) === requestedTimepoint)
      : sessions;
    const dateFiltered = requestedTimepoint === 'during' && requestedDuringDate
      ? timepointFiltered.filter((s) => pulseSessionDateKey(s) === requestedDuringDate)
      : timepointFiltered;
    const sessionFiltered = requestedTimepoint === 'during' && requestedDuringSessionId
      ? (() => {
          const paired = pairedDuringSessionsForSelection(timepointFiltered, requestedDuringSessionId);
          return paired.length > 0
            ? paired
            : timepointFiltered.filter((s) => String(s.id) === requestedDuringSessionId);
        })()
      : dateFiltered;
    const candidateSessions =
      sessionFiltered.length > 0
        ? sessionFiltered
        : (dateFiltered.length > 0 ? dateFiltered : timepointFiltered);

    const activeSessions = candidateSessions.filter((s) => s.status === 'active');
    const currentSession =
      candidateSessions.find((s) => s.status === 'active' && s.audience === 'staff') ||
      candidateSessions.find((s) => s.status === 'active' && s.audience === 'manager') ||
      candidateSessions[0] ||
      null;

    // A specific During checkpoint (picked explicitly via duringSessionId, e.g.
    // from the Trend Analysis checkpoint picker) must pull both its staff and
    // manager sessions regardless of active/paused status — otherwise a
    // deactivated checkpoint silently drops one audience's responses by
    // falling through to the activeSessions/currentSession fallback below,
    // which only ever resolves to a single session.
    const explicitDuringSelection =
      requestedTimepoint === 'during' && Boolean(requestedDuringSessionId) && sessionFiltered.length > 0;
    const sessionsForCurrentRows =
      requestedTimepoint === 'pre' || requestedTimepoint === 'completed'
        ? sessions
        : explicitDuringSelection
          ? sessionFiltered
          : (activeSessions.length > 0 ? activeSessions : currentSession ? [currentSession] : []);
    const currentRows =
      sessionsForCurrentRows.length > 0
        ? (
            await Promise.all(
              sessionsForCurrentRows.map((s) => listMergedResponsesForSession(s.id, requestedStage))
            )
          ).flat()
        : [];
    // Normally 5; 3 for a small organisation an Outlier admin has opted in,
    // but only when every response in this stage started after that switch
    // (see services/confidentialityMinimum.js).
    const minSampleSize = minimumForStageRows(org.settings, currentRows);
    const sponsorshipConfig = sponsorshipConfigFromOrgSettings(org.settings);
    const scopedCurrentRows = filterRowsForManagerScope(
      currentRows,
      selectedManagerIdSet,
      includeManagerSelf
    );
    const completedRows = scopedCurrentRows.filter((r) => r.completed_at);

    const currentScored = completedRows
      .map((r) => responseScoresOutOf40(r))
      .filter((s) => s.valid && s.adoption != null && s.sponsorship != null);

    // Sample-size gate for every org/team-scoped score below (adoption,
    // sponsorship, quadrant distribution). Prevents a narrow manager
    // filter (e.g. down to a single manager) from exposing that small
    // group's actual scores — see DASHBOARD_MIN_SAMPLE_SIZE.
    const orgScoreSampleSizeMet = currentScored.length >= minSampleSize;

    const adoptionScore =
      orgScoreSampleSizeMet && currentScored.length > 0
        ? round1(currentScored.reduce((sum, s) => sum + s.adoption, 0) / currentScored.length)
        : null;
    const sponsorshipScore =
      orgScoreSampleSizeMet && currentScored.length > 0
        ? round1(currentScored.reduce((sum, s) => sum + s.sponsorship, 0) / currentScored.length)
        : null;

    const completedEmployeeRows = completedRows.filter((r) => r.role === 'employee');
    const completedManagerRows = completedRows.filter((r) => r.role === 'admin');
    const completedEmployeeResponses = completedEmployeeRows.length;
    const completedManagerResponses = completedManagerRows.length;

    // RED-068: only employee accounts can answer the survey through a
    // login (the account survey routes in employees.js are employee-only);
    // managers are only ever surveyed through a personal link. Admin
    // accounts are client administrators, not invitees, so counting them
    // added a phantom manager ("6 of 7 invited", "1 of 2 managers", and
    // "0 of 1" on a client with no recipients at all).
    let invitedEmployees = activeUsersByRole.employee || 0;
    let invitedManagers = 0;
    let pulseLinkStaff = pulseLinkByRole.staff;
    let pulseLinkManager = pulseLinkByRole.manager;
    if (managerFilterActive) {
      pulseLinkStaff = inviteRows.filter(
        (r) => r.survey_role === 'staff' && r.manager_invite_id && selectedManagerIdSet.has(r.manager_invite_id)
      ).length;
      pulseLinkManager = includeManagerSelf ? selectedManagerIds.length : 0;
      invitedEmployees = pulseLinkStaff;
      invitedManagers = pulseLinkManager;
    } else {
      invitedEmployees += pulseLinkStaff;
      invitedManagers += pulseLinkManager;
    }
    const pulseLinkInvitedCount = pulseLinkStaff + pulseLinkManager;
    const completedTotal = completedRows.length;
    invitedEmployees = Math.max(invitedEmployees, completedEmployeeResponses);
    invitedManagers = Math.max(invitedManagers, completedManagerResponses);
    const invitedTotal = invitedEmployees + invitedManagers;

    const quadrantBuckets = {
      'Motivated but Lost': 0,
      Optimal: 0,
      'High Risk': 0,
      'Capable but Wary': 0,
    };
    for (const s of currentScored) {
      const q = s.quadrantLabel || quadrantLabel(s.adoption, s.sponsorship);
      quadrantBuckets[q] += 1;
    }
    const quadrantNames = ['Motivated but Lost', 'Optimal', 'High Risk', 'Capable but Wary'];
    const quadrantCounts = quadrantNames.map((name) => quadrantBuckets[name]);
    const quadrantPercents = calculateLargestRemainderPercentages(quadrantCounts);
    const quadrants = quadrantNames.map((name, idx) => ({
      name,
      count: orgScoreSampleSizeMet ? quadrantBuckets[name] : null,
      percent: orgScoreSampleSizeMet ? quadrantPercents[idx] : null,
    }));

    const managerLoadCounts = {
      Sustainable: 0,
      Stretched: 0,
      'At Capacity': 0,
      Overloaded: 0,
    };
    for (const row of completedManagerRows) {
      const scored = responseScoresOutOf40(row);
      if (!scored.valid || scored.managerLoad == null) continue;
      managerLoadCounts[scoreBandForManagerLoad(scored.managerLoad, sponsorshipConfig.loadBandBoundaries)] += 1;
    }
    const loadBandNames = ['Sustainable', 'Stretched', 'At Capacity', 'Overloaded'];
    const managerLoadBandCounts = loadBandNames.map((name) => managerLoadCounts[name]);
    const managerLoadPercents = calculateLargestRemainderPercentages(managerLoadBandCounts);
    // RED-064: this top-level copy of the manager load split reached the
    // browser unfiltered even after the Manager View sections were
    // withheld, so one manager's own band ("Stretched 100%") was visible in
    // the dashboard data and fed Scenario A's "0% overloaded" line. Same
    // floor as the rest of the manager cohort.
    const managerLoadSampleSizeMet = completedManagerRows.length >= minSampleSize;
    const managerLoad = {
      total: completedManagerRows.length,
      sampleSizeMet: managerLoadSampleSizeMet,
      bands: loadBandNames.map((name, idx) => ({
        name,
        count: managerLoadSampleSizeMet ? managerLoadCounts[name] : null,
        percent: managerLoadSampleSizeMet ? managerLoadPercents[idx] : null,
      })),
    };

    const completedScoredRows = completedRows
      .map((row) => ({
        role: row.role,
        scored: responseScoresOutOf40(row),
      }))
      .filter((entry) => entry.scored.valid);

    const employeeScoredRows = completedScoredRows.filter((entry) => entry.role !== 'admin');
    const managerScoredRows = completedScoredRows.filter((entry) => entry.role === 'admin');
    // Same filter-down protection as orgScoreSampleSizeMet, but scoped to
    // the employee/manager cohorts the dimension heatmap and perception-gap
    // analysis compare against each other.
    //
    // Each audience is gated on its own size: an employee average only needs
    // enough employees, a manager average enough managers. A single combined
    // gate used to withhold employee figures (e.g. 10 employees) whenever
    // managers were under the floor, which emptied the Trend Analysis
    // employee dimension charts. Only the perception gap, which compares the
    // two cohorts, needs both (dimensionsSampleSizeMet).
    const employeeDimensionsSampleSizeMet = employeeScoredRows.length >= minSampleSize;
    const managerDimensionsSampleSizeMet = managerScoredRows.length >= minSampleSize;
    const dimensionsSampleSizeMet = employeeDimensionsSampleSizeMet && managerDimensionsSampleSizeMet;
    const averageFor = (values) => {
      if (!values.length) return null;
      return round1(values.reduce((sum, value) => sum + value, 0) / values.length);
    };
    const questionAveragesFor = (rows, questionIds = []) => questionIds.map((questionId) => {
      const values = rows
        .map((entry) => entry?.scored?.answers?.[questionId])
        .filter(Number.isFinite);
      return averageFor(values);
    });

    const dimensions = DIMENSIONS.map((dimension) => {
      const employeeDimensionValues = employeeScoredRows
        .map((entry) => entry.scored.dimensions.find((d) => d.id === dimension.id))
        .filter(Boolean)
        .map((d) => d.average)
        .filter(Number.isFinite);
      const managerDimensionValues = managerScoredRows
        .map((entry) => entry.scored.dimensions.find((d) => d.id === dimension.id))
        .filter(Boolean)
        .map((d) => d.average)
        .filter(Number.isFinite);

      const [employeeQ1Avg, employeeQ2Avg] = questionAveragesFor(
        employeeScoredRows,
        dimension.employeeQuestions
      );
      const [managerQ1Avg, managerQ2Avg] = questionAveragesFor(
        managerScoredRows,
        dimension.managerQuestions
      );

      const employeeAvg = averageFor(employeeDimensionValues);
      const managerAvg = averageFor(managerDimensionValues);
      const employeeIntraGap =
        Number.isFinite(employeeQ1Avg) && Number.isFinite(employeeQ2Avg)
          ? round1(Math.abs(employeeQ1Avg - employeeQ2Avg))
          : null;
      const managerIntraGap =
        Number.isFinite(managerQ1Avg) && Number.isFinite(managerQ2Avg)
          ? round1(Math.abs(managerQ1Avg - managerQ2Avg))
          : null;
      const comparable = !NON_COMPARABLE_DIMENSION_IDS.has(dimension.id);
      const perceptionGap =
        comparable && Number.isFinite(employeeAvg) && Number.isFinite(managerAvg)
          ? round1(Math.abs(employeeAvg - managerAvg))
          : null;

      const employeeHighCount = employeeDimensionValues.filter((value) => value >= 4).length;
      const managerHighCount = managerDimensionValues.filter((value) => value >= 4).length;

      // Below an audience's sample-size floor, expose only structural fields
      // (question ids, counts) for that audience — never averages or gaps
      // for what could be a tiny, re-identifiable group.
      const employeeMet = employeeDimensionsSampleSizeMet;
      const managerMet = managerDimensionsSampleSizeMet;
      const bothMet = employeeMet && managerMet;
      return {
        id: dimension.id,
        label: dimension.employeeLabel,
        managerLabel: dimension.managerLabel,
        comparable,
        sampleSizeMet: bothMet,
        employeeSampleSizeMet: employeeMet,
        managerSampleSizeMet: managerMet,
        employee: {
          questionIds: dimension.employeeQuestions,
          q1Avg: employeeMet ? employeeQ1Avg : null,
          q2Avg: employeeMet ? employeeQ2Avg : null,
          average: employeeMet ? employeeAvg : null,
          count: employeeDimensionValues.length,
          intraGap: employeeMet ? employeeIntraGap : null,
          intraGapFlagged:
            employeeMet
            && Number.isFinite(employeeIntraGap)
            && employeeIntraGap >= INTRA_DIMENSION_DIVERGENCE_THRESHOLD,
        },
        manager: {
          questionIds: dimension.managerQuestions,
          q1Avg: managerMet ? managerQ1Avg : null,
          q2Avg: managerMet ? managerQ2Avg : null,
          average: managerMet ? managerAvg : null,
          count: managerDimensionValues.length,
          intraGap: managerMet ? managerIntraGap : null,
          intraGapFlagged:
            managerMet
            && Number.isFinite(managerIntraGap)
            && managerIntraGap >= INTRA_DIMENSION_DIVERGENCE_THRESHOLD,
        },
        perceptionGap: bothMet ? perceptionGap : null,
        perceptionGapFlagged:
          bothMet && Number.isFinite(perceptionGap) && perceptionGap >= PERCEPTION_GAP_THRESHOLD,
        energyAvg: employeeMet ? employeeAvg : null,
        frictionAvg: managerMet ? managerAvg : null,
        highEnergyPercent: !employeeMet
          ? null
          : employeeDimensionValues.length > 0
            ? round1((employeeHighCount / employeeDimensionValues.length) * 100)
            : 0,
        managerHighPercent: !managerMet
          ? null
          : managerDimensionValues.length > 0
            ? round1((managerHighCount / managerDimensionValues.length) * 100)
            : 0,
      };
    });

    const trendRows = [];

    const managersForBreakdown = managerFilterActive
      ? managerOptions.filter((m) => selectedManagerIdSet.has(m.id))
      : managerOptions;
    const byManager = managersForBreakdown.map((manager) => {
      const managerCompletedRows = completedRows.filter((row) => {
        if (row?.manager_invite_id === manager.id) return true;
        if (!includeManagerSelf) return false;
        return !row?.user_id && row?.role === 'admin' && row?.invite_id === manager.id;
      });
      const managerScored = managerCompletedRows
        .map((row) => responseScoresOutOf40(row))
        .filter((s) => s.valid && s.adoption != null && s.sponsorship != null);
      // This manager's adoption/sponsorship score is an average across
      // their direct reports (employees) — with too few of them it stops
      // being an aggregate and starts being individually identifiable, so
      // it's gated the same way as the org-wide and dimension breakdowns.
      // N2: the floor counts staff answers only. With "include manager
      // self" on, the manager's own response is averaged in but must not
      // lift a team of 4 staff over the floor.
      const managerTeamStaffCount = managerCompletedRows
        .filter((row) => row?.invite_id !== manager.id)
        .map((row) => responseScoresOutOf40(row))
        .filter((s) => s.valid && s.adoption != null && s.sponsorship != null).length;
      const managerTeamSampleSizeMet = managerTeamStaffCount >= minSampleSize;
      const managerAdoption =
        managerTeamSampleSizeMet && managerScored.length > 0
          ? round1(managerScored.reduce((sum, s) => sum + s.adoption, 0) / managerScored.length)
          : null;
      const managerSponsorship =
        managerTeamSampleSizeMet && managerScored.length > 0
          ? round1(managerScored.reduce((sum, s) => sum + s.sponsorship, 0) / managerScored.length)
          : null;
      const managerQuadrant =
        managerAdoption != null && managerSponsorship != null
          ? quadrantLabel(managerAdoption, managerSponsorship)
          : null;

      // managerLoadBand is the lead manager's own self-report answer (see
      // managerSelfMetrics below, sourced from the same
      // sponsorshipLoadScore), so on a suppressed row it identifies one
      // person outright — same reasoning as adoption/sponsorship/quadrant
      // just above, and the same reasoning reportDataAssembler.js already
      // applies to manager_load_band in the report's team table (PT-01).
      let loadBand = null;
      if (managerTeamSampleSizeMet) {
        const managerSelfRow = completedRows.find(
          (row) => !row?.user_id && row?.role === 'admin' && row?.invite_id === manager.id
        );
        if (managerSelfRow) {
          const selfScore = responseScoresOutOf40(managerSelfRow);
          loadBand = selfScore.valid && selfScore.managerLoad != null
            ? scoreBandForManagerLoad(selfScore.managerLoad, sponsorshipConfig.loadBandBoundaries)
            : null;
        }
      }

      return {
        managerId: manager.id,
        managerName: manager.displayName || manager.email,
        managerEmail: manager.email,
        // RED-067: the client-facing label for this manager's team, used
        // wherever the team is named outside the admin's own roster.
        teamName: teamNameFromGroupValues(manager.groupValues),
        directReportInvitedCount: inviteRows.filter((r) => r.manager_invite_id === manager.id).length,
        directReportCompletedCount: completedRows.filter(
          (row) => row.manager_invite_id === manager.id && row.invite_id !== manager.id
        ).length,
        completedResponses: managerCompletedRows.length,
        adoptionScore: managerAdoption,
        sponsorshipScore: managerSponsorship,
        quadrant: managerQuadrant,
        sampleSizeMet: managerTeamSampleSizeMet,
        managerLoadBand: loadBand,
        trend: [],
      };
    });

    const managerInviteMap = new Map(managerOptions.map((row) => [row.id, row]));
    const managerSelfMetrics = completedManagerRows
      .map((row) => {
        const scored = responseScoresOutOf40(row);
        if (!scored.valid) return null;
        const managerId = row?.invite_id || null;
        if (!managerId) return null;
        const managerProfile = managerInviteMap.get(managerId) || null;
        const receivedScore = scored.sponsorshipReceivedScore;
        const capacityScore = scored.sponsorshipCapacityScore;
        // Manager Load: MQ5 + MQ6 + MQ15 + MQ16 (4 to 20), Study Reference Guide 4.3.
        const loadScore = scored.managerLoad;
        if (receivedScore == null || capacityScore == null || loadScore == null) return null;
        const loadBand = scoreBandForManagerLoad(loadScore, sponsorshipConfig.loadBandBoundaries);
        const chainState = classifySponsorshipChainState(receivedScore, capacityScore, {
          receivedThreshold: sponsorshipConfig.receivedThreshold,
          capacityThreshold: sponsorshipConfig.capacityThreshold,
        });
        return {
          managerId,
          managerName: managerProfile?.displayName || managerProfile?.email || null,
          managerEmail: managerProfile?.email || null,
          receivedScore,
          capacityScore,
          adoptionScore: scored.adoption,
          sponsorshipScore: scored.sponsorship,
          loadScore,
          loadBand,
          chainState,
        };
      })
      .filter(Boolean);

    const managerRespondentCount = managerSelfMetrics.length;
    // RED-064 (regression of RED-022 / RED-038): every figure below is built
    // from the managers' own answers, so with fewer than
    // DASHBOARD_MIN_SAMPLE_SIZE manager respondents it stops being an
    // aggregate. With one manager it is that person's answers verbatim.
    // People View and the Word report already withhold this data at the
    // same floor (reportDataAssembler.js managerSampleSizeMet); the Manager
    // View now does too, for the score tiles, sub-scores, load bands, chain
    // states, the load x chain matrix and the team table.
    const managerCohortSampleSizeMet = managerRespondentCount >= minSampleSize;
    if (!managerCohortSampleSizeMet) {
      // A team's load band is its lead manager's own answer: withheld with
      // the rest of the cohort's figures.
      for (const row of byManager) row.managerLoadBand = null;
    }
    const managerAdoptionAvg =
      managerCohortSampleSizeMet && managerRespondentCount > 0
        ? round1(
            managerSelfMetrics.reduce((sum, row) => sum + row.adoptionScore, 0) / managerRespondentCount
          )
        : null;
    const managerSponsorshipAvg =
      managerCohortSampleSizeMet && managerRespondentCount > 0
        ? round1(
            managerSelfMetrics.reduce((sum, row) => sum + row.sponsorshipScore, 0) / managerRespondentCount
          )
        : null;
    const receivedAvg =
      managerCohortSampleSizeMet && managerRespondentCount > 0
        ? round1(
            managerSelfMetrics.reduce((sum, row) => sum + row.receivedScore, 0) / managerRespondentCount
          )
        : null;
    const capacityAvg =
      managerCohortSampleSizeMet && managerRespondentCount > 0
        ? round1(
            managerSelfMetrics.reduce((sum, row) => sum + row.capacityScore, 0) / managerRespondentCount
          )
        : null;
    const receivedThresholdStatus = !managerCohortSampleSizeMet
      ? 'Insufficient Data'
      : receivedAvg != null && receivedAvg >= sponsorshipConfig.receivedThreshold
        ? 'Above Threshold'
        : 'Below Threshold';
    const capacityThresholdStatus = !managerCohortSampleSizeMet
      ? 'Insufficient Data'
      : capacityAvg != null && capacityAvg >= sponsorshipConfig.capacityThreshold
        ? 'Above Threshold'
        : 'Below Threshold';

    const loadBandNamesV3 = sponsorshipLoadBandOrder();
    const loadBandCountsV3 = Object.fromEntries(loadBandNamesV3.map((name) => [name, 0]));
    for (const row of managerSelfMetrics) {
      loadBandCountsV3[row.loadBand] += 1;
    }
    const loadBandPercentsV3 = calculateLargestRemainderPercentages(
      loadBandNamesV3.map((name) => loadBandCountsV3[name] || 0)
    );
    const loadBandsV3 = loadBandNamesV3.map((name, idx) => ({
      name,
      count: managerCohortSampleSizeMet ? loadBandCountsV3[name] || 0 : null,
      percent: managerCohortSampleSizeMet ? loadBandPercentsV3[idx] || 0 : null,
    }));

    const chainStateNames = sponsorshipChainStateOrder();
    const chainStateCounts = Object.fromEntries(chainStateNames.map((name) => [name, 0]));
    for (const row of managerSelfMetrics) {
      chainStateCounts[row.chainState] += 1;
    }
    const chainStatePercents = calculateLargestRemainderPercentages(
      chainStateNames.map((name) => chainStateCounts[name] || 0)
    );
    const chainStates = chainStateNames.map((name, idx) => ({
      name,
      count: managerCohortSampleSizeMet ? chainStateCounts[name] || 0 : null,
      percent: managerCohortSampleSizeMet ? chainStatePercents[idx] || 0 : null,
    }));
    const chainMajority = managerCohortSampleSizeMet
      ? [...chainStates].sort((a, b) => b.percent - a.percent)[0] || null
      : null;

    const matrixSeverityClass = (loadBand, chainState) => {
      if (loadBand === 'Sustainable' && chainState === 'Chain Functioning') return 'cx0';
      if (
        (loadBand === 'Sustainable' && chainState !== 'Chain Functioning')
        || (loadBand === 'Stretched' && chainState === 'Chain Functioning')
      ) return 'cx1';
      if (
        loadBand === 'Stretched'
        && (chainState === 'Breaking at Manager Level' || chainState === 'Managers Resilient, Under-Supported')
      ) return 'cx2';
      if (
        (loadBand === 'Stretched' && chainState === 'Sponsorship Failed at Both Levels')
        || (loadBand === 'At Capacity'
          && (chainState === 'Breaking at Manager Level' || chainState === 'Managers Resilient, Under-Supported'))
      ) return 'cx3';
      if (
        (loadBand === 'At Capacity' && chainState === 'Sponsorship Failed at Both Levels')
        || (loadBand === 'Overloaded' && chainState === 'Managers Resilient, Under-Supported')
      ) return 'cx4';
      if (loadBand === 'Overloaded' && chainState === 'Sponsorship Failed at Both Levels') return 'cx5';
      return 'cx3';
    };

    const matrixRowOrder = loadBandNamesV3;
    const matrixColOrder = chainStateNames;
    const matrixCountMap = new Map();
    for (const row of managerSelfMetrics) {
      const key = `${row.loadBand}::${row.chainState}`;
      matrixCountMap.set(key, (matrixCountMap.get(key) || 0) + 1);
    }
    // Aggregated across every manager org-wide, so a legitimate aggregate
    // regardless of team size — but with very few managers overall (not
    // per-team; see managerTeamSampleSizeMet above for that), a per-cell
    // count is small enough to identify a specific manager, exactly the
    // reasoning reportDataAssembler.js already applies to its equivalent
    // load_chain_matrix via managerSampleSizeMet. className stays populated
    // even when suppressed — it's a function of the axis position
    // (loadBand/chainState), not of the count, so it carries no data.
    const crossMatrixRows = matrixRowOrder.map((loadBand) => ({
      loadBand,
      cells: matrixColOrder.map((chainState) => {
        const count = managerCohortSampleSizeMet
          ? matrixCountMap.get(`${loadBand}::${chainState}`) || 0
          : null;
        return {
          chainState,
          count,
          className: matrixSeverityClass(loadBand, chainState),
        };
      }),
    }));
    const crossMatrixTotal = crossMatrixRows.reduce(
      (sum, row) => sum + row.cells.reduce((rowSum, cell) => rowSum + (cell.count || 0), 0),
      0
    );

    const managerMetricsByManagerId = managerSelfMetrics.reduce((acc, item) => {
      if (!acc[item.managerId]) acc[item.managerId] = [];
      acc[item.managerId].push(item);
      return acc;
    }, {});
    const teamRows = Object.entries(managerMetricsByManagerId).map(([managerId, items]) => {
      const manager = managerInviteMap.get(managerId) || {};
      // managerBreakdown carries sampleSizeMet (byManager, above) — check
      // it before computing anything else, since every field below is
      // disclosive at this same per-team floor: chainState and loadBand
      // are derived from the same manager self-report fields
      // (sponsorshipReceivedScore/sponsorshipCapacityScore/sponsorshipLoadScore)
      // that manager_load_band comes from, which PT-01 already treats as
      // identifying a single person on a suppressed row in the report's
      // team table. This is that same data, same reasoning, on the live
      // dashboard's Section 4 instead.
      const managerBreakdown = byManager.find((row) => row.managerId === managerId) || null;
      // RED-064: chain state, load band and the received/capacity averages
      // on this row come from the manager's own answers, so the row needs
      // both its team's floor and the manager cohort's floor.
      const sampleSizeMet = (managerBreakdown?.sampleSizeMet ?? false) && managerCohortSampleSizeMet;
      // RED-067: a manager with no team set used to be labelled with their
      // own name or email prefix, putting a personal identifier into a
      // client-facing table. People View already groups these as
      // "Unassigned"; this matches it.
      const teamName = teamNameFromGroupValues(manager.groupValues, UNASSIGNED_TEAM_LABEL);
      const responses = managerBreakdown?.directReportCompletedCount || 0;

      if (!sampleSizeMet) {
        return { teamName, managerId, responses, chainState: null, loadBand: null, receivedAvg: null, capacityAvg: null };
      }

      const chainTally = {};
      const loadTally = {};
      for (const item of items) {
        chainTally[item.chainState] = (chainTally[item.chainState] || 0) + 1;
        loadTally[item.loadBand] = (loadTally[item.loadBand] || 0) + 1;
      }
      const chainState = Object.keys(chainTally).sort((a, b) => {
        if (chainTally[b] !== chainTally[a]) return chainTally[b] - chainTally[a];
        return chainSeverityRank(b) - chainSeverityRank(a);
      })[0] || 'Chain Functioning';
      const loadBand = Object.keys(loadTally).sort((a, b) => {
        if (loadTally[b] !== loadTally[a]) return loadTally[b] - loadTally[a];
        return loadSeverityRank(b) - loadSeverityRank(a);
      })[0] || 'Sustainable';
      const receivedAvg1to5 = round1(
        items.reduce((sum, item) => sum + item.receivedScore / 4, 0) / items.length
      );
      const capacityAvg1to5 = round1(
        items.reduce((sum, item) => sum + item.capacityScore / 4, 0) / items.length
      );

      return { teamName, managerId, responses, chainState, loadBand, receivedAvg: receivedAvg1to5, capacityAvg: capacityAvg1to5 };
    });
    const sortedTeamRows = [...teamRows].sort((a, b) => {
      const chainDiff = chainSeverityRank(b.chainState) - chainSeverityRank(a.chainState);
      if (chainDiff !== 0) return chainDiff;
      const loadDiff = loadSeverityRank(b.loadBand) - loadSeverityRank(a.loadBand);
      if (loadDiff !== 0) return loadDiff;
      return b.responses - a.responses;
    });
    const teamRowsLimited = sortedTeamRows.slice(0, sponsorshipConfig.teamTableDisplayLimit);

    const failingBothPercent =
      chainStates.find((state) => state.name === 'Sponsorship Failed at Both Levels')?.percent || 0;
    const managerCohortWithheldLabel = 'Insufficient data';
    const highRiskTeamCount = sortedTeamRows.filter(
      (row) => row.chainState === 'Sponsorship Failed at Both Levels'
    ).length;
    const subScoresBelowThresholdPct =
      managerRespondentCount > 0
        ? round1(
            ((managerSelfMetrics.filter(
              (row) =>
                row.receivedScore < sponsorshipConfig.receivedThreshold
                || row.capacityScore < sponsorshipConfig.capacityThreshold
            ).length
              || 0)
              / managerRespondentCount)
            * 100
          )
        : 0;
    const receivedBelowThreshold = receivedAvg == null || receivedAvg < sponsorshipConfig.receivedThreshold;
    const capacityBelowThreshold = capacityAvg == null || capacityAvg < sponsorshipConfig.capacityThreshold;
    const interventionRequired = receivedBelowThreshold || capacityBelowThreshold;

    // The sponsorship chain has four possible states, matching the same
    // Received × Capacity split used everywhere else on this page (badges,
    // per-manager chain states): both clear threshold, both fail it, or only
    // one fails — and the two single-failure states are not equivalent, so
    // each needs its own headline rather than collapsing into one verdict.
    let verdictState;
    let verdictHeadline;
    let verdictBody;
    if (!managerCohortSampleSizeMet) {
      verdictState = 'insufficient_data';
      verdictHeadline = 'Not enough manager responses to show this view.';
      verdictBody = `Manager results are shown once at least ${minSampleSize} managers have responded, so no individual's answers can be identified.`;
    } else if (!receivedBelowThreshold && !capacityBelowThreshold) {
      verdictState = 'functioning';
      verdictHeadline = 'The sponsorship chain is functioning.';
      verdictBody = 'Leaders are receiving support and have capacity to sponsor change through their teams.';
    } else if (receivedBelowThreshold && capacityBelowThreshold) {
      verdictState = 'failed';
      verdictHeadline = 'The sponsorship chain is not functioning.';
      verdictBody = 'Managers are absorbing pressure from both directions — and the window to act is now.';
    } else if (receivedBelowThreshold) {
      verdictState = 'resilient-under-supported';
      verdictHeadline = 'Managers are resilient, but under-supported.';
      verdictBody = "Your management layer has what it takes to sponsor their own teams — but they're doing it without adequate backing from senior leadership. That's not sustainable without support from above.";
    } else {
      verdictState = 'at-risk-leadership';
      verdictHeadline = 'Managers are supported, but not resilient enough.';
      verdictBody = "Your management layer is receiving credible backing from senior leadership — but they don't yet have the capacity to carry that support down to their teams. That's not sustainable without more resilience at the manager level.";
    }

    // A suppressed team's row carries chainState: null (see teamRows
    // above) — teamChainBreakdownSignal's own state comparisons already
    // skip a null row (it can't match 'Sponsorship Failed at Both Levels'
    // or become highestUrgencyTeam), but it would still land in teamList
    // by name with 'Unknown' state, which is exactly the outcome the
    // suppression is meant to prevent: the AI-written banner is prose,
    // not a table, so a named-but-blanked team can still get quoted or
    // singled out in a sentence. Filtering here, not in
    // teamChainBreakdownSignal, keeps that function ignorant of
    // suppression policy and keeps the policy in one place with the rest
    // of this gate.
    const sampleSizeMetTeamRows = sortedTeamRows.filter((row) => row.chainState != null);
    const withheldShownTeamCount = teamRowsLimited.filter((row) => row.chainState == null).length;
    // RED-064: no AI or fallback commentary is written about a cohort too
    // small to report on; it would describe the withheld figures in prose.
    const sponsorshipSignals = !managerCohortSampleSizeMet ? null : buildSponsorshipSectionSignals({
      header: {
        clientName: org.name,
        stage: requestedTimepoint,
        threshold: READINESS_THRESHOLD,
        managerCount: managerRespondentCount,
        managerAdoptionScore: managerAdoptionAvg,
        managerSponsorshipScore: managerSponsorshipAvg,
      },
      subScores: {
        received: { avg: receivedAvg, threshold: sponsorshipConfig.receivedThreshold },
        capacity: { avg: capacityAvg, threshold: sponsorshipConfig.capacityThreshold },
      },
      load: { bands: loadBandsV3 },
      chain: { states: chainStates },
      crossMatrix: { rows: crossMatrixRows },
      teams: {
        rows: sampleSizeMetTeamRows,
        shownRows: teamRowsLimited.filter((row) => row.chainState != null),
        withheldCount: sortedTeamRows.length - sampleSizeMetTeamRows.length,
      },
    });
    const sponsorshipAnalysis = {
      verdict: {
        state: verdictState,
        headline: verdictHeadline,
        body: verdictBody,
        badge: !managerCohortSampleSizeMet
          ? managerCohortWithheldLabel
          : interventionRequired ? 'Intervention Required' : 'Monitoring',
        badgeVariant: !managerCohortSampleSizeMet ? 'grey' : interventionRequired ? 'red' : 'amber',
        interventionRequired: managerCohortSampleSizeMet && interventionRequired,
        provenance: `Based on ${managerRespondentCount} manager responses · Derived from MQ9-MQ16 · Threshold: ${sponsorshipConfig.receivedThreshold}/20 per sub-score`,
        chips: managerCohortSampleSizeMet
          ? [
            { label: 'Sub-scores below threshold', value: `${Math.round(subScoresBelowThresholdPct)}%` },
            { label: 'Chain failure', value: `${failingBothPercent}% of managers` },
            { label: 'High-risk teams', value: `${highRiskTeamCount} teams identified` },
          ]
          : [],
      },
      config: {
        receivedThreshold: sponsorshipConfig.receivedThreshold,
        capacityThreshold: sponsorshipConfig.capacityThreshold,
        loadBandBoundaries: sponsorshipConfig.loadBandBoundaries,
        teamTableDisplayLimit: sponsorshipConfig.teamTableDisplayLimit,
        aiSignalsEnabled: sponsorshipConfig.aiSignalsEnabled,
      },
      // D-024: the Manager View header's "Avg Adoption Score" / "Avg
      // Sponsorship Score" tiles read the same org-wide kpis.adoptionScore/
      // sponsorshipScore the Organisation View uses, directly under a
      // banner claiming "Scores on this page reflect manager responses
      // only" -- exposing the actual manager-cohort averages here so the
      // frontend can show what the banner already promises.
      cohort: {
        managerRespondentCount,
        managerAdoptionAvg,
        managerSponsorshipAvg,
        sampleSizeMet: managerCohortSampleSizeMet,
        minSampleSize: minSampleSize,
      },
      section1: {
        cardLabel: 'AVG SCORE OVERVIEW · MANAGER COHORT ONLY',
        explainer:
          "The two average scores shown here reflect the manager cohort only and will differ from organisation-wide figures. Together, they show whether sponsorship is flowing properly through your management layer: not just whether managers are supported from above, but whether they're equipped to pass that support down to their own teams. Both must be HIGH for the sponsorship chain to be considered functioning.",
        whatThisMeasures: {
          received:
            'Whether senior leaders are visibly modelling the change, staying present under pressure, communicating the rationale clearly, and speaking with one voice.',
          capacity:
            'Whether managers have the autonomy, organisational support, personal resilience, and change leadership skills to sponsor their own teams effectively.',
        },
        received: {
          avg: receivedAvg,
          denominator: 20,
          questionRangeLabel: 'MQ9 — MQ12',
          threshold: sponsorshipConfig.receivedThreshold,
          status: receivedThresholdStatus,
          trackPercent: receivedAvg == null ? 0 : round1((receivedAvg / 20) * 100),
        },
        capacity: {
          avg: capacityAvg,
          denominator: 20,
          questionRangeLabel: 'MQ13 — MQ16',
          threshold: sponsorshipConfig.capacityThreshold,
          status: capacityThresholdStatus,
          trackPercent: capacityAvg == null ? 0 : round1((capacityAvg / 20) * 100),
        },
      },
      section2: {
        cardLabel: `Section 2 — Manager Load Report · ${managerRespondentCount} manager respondents`,
        explainer:
          'Measures the current capacity of each manager to absorb and lead additional change — scored from four questions about their workload, bandwidth, and self-reported sustainable load.',
        bands: loadBandsV3.map((band) => ({
          ...band,
          critical: band.name === 'Overloaded' && band.percent > 10,
        })),
      },
      section3: {
        cardLabel: 'Section 3 — Sponsorship Chain Matrix · % of managers per quadrant',
        explainer:
          'Classifies each manager respondent into one of four sponsorship chain states by crossing whether they are receiving adequate senior sponsorship with whether they have the capacity to sponsor their own team.',
        states: chainStates,
        majorityState: chainMajority?.name || null,
      },
      section4: {
        cardLabel: `Section 4 — Load Band × Chain State · Manager count (n=${managerRespondentCount})`,
        explainer:
          'Crosses manager capacity (load band) against sponsorship chain state to identify which specific managers are simultaneously overloaded and unsupported — the group where intervention is most urgent before any change program is launched.',
        rows: crossMatrixRows,
        columnOrder: matrixColOrder,
        totalManagers: managerRespondentCount,
        totalCellCount: crossMatrixTotal,
      },
      section5: {
        // H1 follow-up: the insight below only describes teams that cleared
        // the floor, so the header says how many of the shown teams are
        // withheld, and both add up to the same total.
        cardLabel: `Section 4 — Team-Level Sponsorship Chain Breakdown · Showing ${teamRowsLimited.length} of ${sortedTeamRows.length} teams${
          withheldShownTeamCount > 0
            ? ` (${withheldShownTeamCount} withheld: fewer than ${minSampleSize} staff responses)`
            : ''
        }`,
        withheldCount: sortedTeamRows.length - sampleSizeMetTeamRows.length,
        explainer:
          'Maps the sponsorship chain state to each team — distinguishing teams with local failure from those experiencing the broader organisational pattern, and identifying which teams require targeted pre-launch engagement.',
        rows: teamRowsLimited,
        totalRows: sortedTeamRows.length,
      },
      signals: sponsorshipConfig.aiSignalsEnabled && managerCohortSampleSizeMet ? sponsorshipSignals : null,
    };
    // Below the sample-size floor every quadrant.percent is null (see
    // orgScoreSampleSizeMet above) — without this guard, sorting by
    // percent||0 would stably resolve to the first quadrant name every
    // time and leak a spurious "modal quadrant" label into score-card
    // fallback text for a group that was supposed to be suppressed.
    const currentQuadrantForScoreCards =
      adoptionScore != null && sponsorshipScore != null
        ? quadrantLabel(adoptionScore, sponsorshipScore)
        : orgScoreSampleSizeMet
          ? [...quadrants].sort((a, b) => (Number(b?.percent) || 0) - (Number(a?.percent) || 0))[0]?.name || null
          : null;
    // RED-065: the score-card wording used the most common individual
    // quadrant ("the majority ... within the Optimal quadrant") while the
    // verdict, Trend Analysis and the Word report use the organisation's
    // own classification from its average scores, so a Not Cleared, High
    // Risk organisation could read "Optimal". Every headline now uses the
    // organisation-level classification.
    const orgQuadrant =
      adoptionScore != null && sponsorshipScore != null ? quadrantLabel(adoptionScore, sponsorshipScore) : null;
    const modalQuadrantForScoreCards = orgQuadrant;
    const scoreCardSignals = buildTopScoreCardSignals({
      clientName: org.name,
      adoptionScore,
      sponsorshipScore,
      threshold: READINESS_THRESHOLD,
      receivedScore: receivedAvg,
      capacityScore: capacityAvg,
      subScoreThreshold: sponsorshipConfig.receivedThreshold,
      currentQuadrant: currentQuadrantForScoreCards,
      modalQuadrant: modalQuadrantForScoreCards,
      assessmentStage: normalizeAssessmentStageLabel(requestedTimepoint),
      respondentCount: completedTotal,
    });

    const previousWaveAdoptionScore = trendRows.length >= 2 ? trendRows[1].adoptionScore : null;
    const previousWaveSponsorshipScore = trendRows.length >= 2 ? trendRows[1].sponsorshipScore : null;
    const adoptionDelta = scoreDelta(adoptionScore, previousWaveAdoptionScore);
    const sponsorshipDelta = scoreDelta(sponsorshipScore, previousWaveSponsorshipScore);
    const launchVerdict = verdictForScores(adoptionScore, sponsorshipScore, READINESS_THRESHOLD);
    const launchHeadline = headlineForVerdict(launchVerdict);
    const launchStatusLabel = launchVerdict === 'cleared' ? 'Cleared to Launch' : 'Not Cleared';
    const likelihoodSignal = buildLikelihoodWhatThisMeansSignal({
      currentQuadrant: currentQuadrantForScoreCards,
      // Pass null (not 0) when suppressed — buildLikelihoodWhatThisMeansSignal
      // treats a genuine 0% as real data and narrates it, but treats
      // non-finite (null/undefined) as "no distribution" and falls back
      // instead. Coercing suppressed values to 0 here would have produced a
      // misleading "0% of respondents..." narrative for a tiny, gated group.
      optimalPct: orgScoreSampleSizeMet ? quadrants.find((entry) => entry.name === 'Optimal')?.percent : null,
      motivatedLostPct: orgScoreSampleSizeMet
        ? quadrants.find((entry) => entry.name === 'Motivated but Lost')?.percent
        : null,
      capableWaryPct: orgScoreSampleSizeMet
        ? quadrants.find((entry) => entry.name === 'Capable but Wary')?.percent
        : null,
      highRiskPct: orgScoreSampleSizeMet ? quadrants.find((entry) => entry.name === 'High Risk')?.percent : null,
      launchStatus: launchStatusLabel,
    });
    const quadrantSignal = buildQuadrantExplanationSignal({
      optimalPct: quadrants.find((entry) => entry.name === 'Optimal')?.percent || 0,
      motivatedLostPct: quadrants.find((entry) => entry.name === 'Motivated but Lost')?.percent || 0,
      capableWaryPct: quadrants.find((entry) => entry.name === 'Capable but Wary')?.percent || 0,
      highRiskPct: quadrants.find((entry) => entry.name === 'High Risk')?.percent || 0,
      adoptionScore,
      sponsorshipScore,
      threshold: READINESS_THRESHOLD,
      currentQuadrant: currentQuadrantForScoreCards,
    });
    const quadrantSignalContext = {
      clientName: org.name || null,
      assessmentStage: normalizeAssessmentStageLabel(requestedTimepoint),
      respondentCount: completedTotal,
      orgQuadrant: currentQuadrantForScoreCards,
      largestDeficitQuadrant: quadrantSignal.largestDeficitName,
      largestDeficitPct: quadrantSignal.largestDeficitPct,
      optimalPct: quadrantSignal.optimalPct,
    };

    const baseAlerts = [];
    const overloadedBand = managerLoad.bands.find((b) => b.name === 'Overloaded');
    if (overloadedBand && overloadedBand.percent > 10) {
      baseAlerts.push({
        level: 'critical',
        title: `${overloadedBand.percent}% of managers are overloaded`,
        body: 'Launching with overloaded managers increases burnout risk. Reduce manager load before rollout.',
      });
    }
    if (adoptionScore != null && adoptionScore >= READINESS_THRESHOLD && adoptionDelta != null && adoptionDelta > 0) {
      baseAlerts.push({
        level: 'info',
        title: 'Adoption readiness is above threshold',
        body: 'Org conditions indicate teams can absorb change, pending sponsorship strength.',
      });
    }
    const sponsorshipDecliningAlerts = buildSponsorshipDecliningAlert({
      currentSponsorship: sponsorshipScore,
      previousSponsorship: previousWaveSponsorshipScore,
    });
    const dimensionFloorAlerts = buildDimensionFloorAlerts({ dimensions });
    const teamOutlierAlerts = buildTeamOutlierAlerts({
      byManager,
      orgAdoptionScore: adoptionScore,
      orgSponsorshipScore: sponsorshipScore,
    });
    const thresholdCrossingAlerts = buildThresholdCrossingAlerts({
      currentAdoption: adoptionScore,
      previousAdoption: previousWaveAdoptionScore,
      currentSponsorship: sponsorshipScore,
      previousSponsorship: previousWaveSponsorshipScore,
      threshold: READINESS_THRESHOLD,
    });
    const allAlerts = [
      ...baseAlerts,
      ...sponsorshipDecliningAlerts,
      ...dimensionFloorAlerts,
      ...teamOutlierAlerts,
      ...thresholdCrossingAlerts,
    ];
    const prioritizedAlerts = prioritizeAndCapAlerts(allAlerts, 5);
    const optimalQuadrant = quadrants.find((entry) => entry.name === 'Optimal');
    const highRiskQuadrant = quadrants.find((entry) => entry.name === 'High Risk');
    const soWhatFallback = SCORE_CARD_SIGNAL_PROMPTS.likelihood.fallback;
    const aiRenderDeadlineMs = readPositiveIntEnv('CLAUDE_SUMMARY_RENDER_DEADLINE_MS', 350);
    let soWhat = soWhatFallback;
    let soWhatStatus = 'fallback';
    // Skip the AI narrative entirely below the sample-size floor — don't
    // even send the org a prompt built from a suppressed group's numbers.
    // generatePulseSoWhatSummary's own clampPercent() would otherwise turn
    // a null/suppressed optimalPercent/highRiskPercent into a literal 0,
    // handing the model a specific (and misleading) figure to narrate.
    if (!orgScoreSampleSizeMet) {
      soWhatStatus = 'suppressed';
    } else {
      const soWhatAttempt = await runWithDeadline(
        () => generatePulseSoWhatSummary({
          orgName: org.name,
          completedTotal,
          adoptionScore,
          sponsorshipScore,
          threshold: READINESS_THRESHOLD,
          optimalPercent: optimalQuadrant?.percent || 0,
          highRiskPercent: highRiskQuadrant?.percent || 0,
          overloadedPercent: managerLoadSampleSizeMet ? overloadedBand?.percent || 0 : null,
          alertTitles: prioritizedAlerts.alerts.map((alert) => alert.title),
        }),
        aiRenderDeadlineMs
      );
      if (soWhatAttempt.value) {
        soWhat = soWhatAttempt.value;
        soWhatStatus = 'ready';
      } else if (soWhatAttempt.timedOut) {
        soWhatStatus = 'timeout';
      } else if (soWhatAttempt.error) {
        soWhatStatus = 'unavailable';
      }
    }

    const perceptionGapMinSamples = minSampleSize;
    // Same employee/manager cohort gate as dimensionsSampleSizeMet above —
    // reused directly so this can never drift out of sync with what
    // `dimensions` itself already suppresses.
    const perceptionGapSampleSizeMet = dimensionsSampleSizeMet;
    const perceptionGapFlaggedItems = perceptionGapSampleSizeMet
      ? buildPerceptionGapFlaggedItems({
        dimensions,
        threshold: PERCEPTION_GAP_THRESHOLD,
      })
      : [];
    const perceptionGapAiDeadlineMs = readPositiveIntEnv(
      'CLAUDE_PERCEPTION_GAP_RENDER_DEADLINE_MS',
      1500
    );
    let perceptionGapText = null;
    let perceptionGapSource = 'none';
    if (!perceptionGapSampleSizeMet) {
      perceptionGapSource = 'suppressed';
    } else if (perceptionGapFlaggedItems.length === 0) {
      perceptionGapSource = 'none';
    } else {
      const fallbackNarrative = buildPerceptionGapFallbackNarrative({
        items: perceptionGapFlaggedItems,
        threshold: PERCEPTION_GAP_THRESHOLD,
      });
      perceptionGapText = fallbackNarrative;
      perceptionGapSource = 'fallback';
      const perceptionGapAttempt = await runWithDeadline(
        () => requestPerceptionGapAiNarrative({
          orgName: org.name,
          items: perceptionGapFlaggedItems,
          threshold: PERCEPTION_GAP_THRESHOLD,
          employeeCount: employeeScoredRows.length,
          managerCount: managerScoredRows.length,
        }),
        perceptionGapAiDeadlineMs
      );
      if (perceptionGapAttempt.value) {
        perceptionGapText = perceptionGapAttempt.value;
        perceptionGapSource = 'ai';
      }
    }
    const perceptionGapAnalysis = {
      threshold: PERCEPTION_GAP_THRESHOLD,
      minSampleSize: perceptionGapMinSamples,
      sampleSizeMet: perceptionGapSampleSizeMet,
      employeeCount: employeeScoredRows.length,
      managerCount: managerScoredRows.length,
      flaggedCount: perceptionGapFlaggedItems.length,
      flagged: perceptionGapFlaggedItems,
      source: perceptionGapSource,
      text: perceptionGapText,
    };

    // buildExecutiveSummaryContent always renders full narrative text
    // (percentages, scenario prose) with no internal "insufficient data"
    // handling — below the sample-size floor, skip calling it rather than
    // let it narrate a suppressed group's numbers as if they were real.
    const executiveSummary = orgScoreSampleSizeMet
      ? buildExecutiveSummaryContent({
        adoptionScore,
        sponsorshipScore,
        sponsorshipDelta,
        threshold: READINESS_THRESHOLD,
        optimalPercent: optimalQuadrant?.percent || 0,
        highRiskPercent: highRiskQuadrant?.percent || 0,
        overloadedPercent: managerLoadSampleSizeMet ? overloadedBand?.percent || 0 : null,
        criticalLoadPercent: managerLoad.bands
          .filter((band) => band.name === 'At Capacity' || band.name === 'Overloaded')
          .reduce((sum, band) => sum + (band.percent || 0), 0),
        interventionRequired:
          (sponsorshipScore != null && sponsorshipScore < READINESS_THRESHOLD)
          || ((overloadedBand?.percent || 0) > 10)
          || ((optimalQuadrant?.percent || 0) < 25),
        completedTotal,
      })
      : { sampleSizeMet: false, minSampleSize: minSampleSize };

    schedulePulseAlertNotifications({
      clientOrgId: org.id,
      orgName: org.name,
      alerts: allAlerts.filter((a) => a.level === 'critical' || a.level === 'warning'),
    });

    const employeeRowsWithManagerTag = completedEmployeeRows.filter((row) => row.manager_invite_id).length;
    const managersWithComparableTeamSize = byManager.filter((row) => row.sampleSizeMet).length;
    const teamSuppressedManagerCount = Math.max(0, byManager.length - managersWithComparableTeamSize);

    res.json({
      currentSession: currentSession ? publicPulseSessionRow(currentSession) : null,
      sessions: sessions.map(publicPulseSessionRow),
      kpis: {
        invitedTotal,
        invitedEmployees,
        invitedManagers,
        pulseLinkInvitedCount,
        completedTotal,
        completedEmployees: completedEmployeeResponses,
        completedManagers: completedManagerResponses,
        participationRate: round1(ratio(completedTotal, invitedTotal) * 100),
        employeeParticipationRate: round1(
          ratio(completedEmployeeResponses, invitedEmployees) * 100
        ),
        managerParticipationRate: round1(
          ratio(completedManagerResponses, invitedManagers) * 100
        ),
        pulseLinkInvitedStaff: pulseLinkStaff,
        pulseLinkInvitedManager: pulseLinkManager,
        adoptionScore,
        sponsorshipScore,
        adoptionDelta,
        sponsorshipDelta,
        launchVerdict,
        launchHeadline,
        orgQuadrant,
      },
      scoreSemantics: {
        threshold: READINESS_THRESHOLD,
        averaging: 'pooled_completed_respondents',
      },
      // Minimum respondent count required before any score/quadrant/
      // dimension breakdown is populated for a given scope — see
      // DASHBOARD_MIN_SAMPLE_SIZE. orgSampleSizeMet gates kpis.adoptionScore/
      // sponsorshipScore, quadrants, executiveSummary, and the AI "so what"
      // narrative; dimensionsSampleSizeMet gates the dimensions heatmap and
      // perceptionGapAnalysis; each byManager row carries its own
      // sampleSizeMet for that manager's team.
      minSampleSize: minSampleSize,
      // Small-organisation minimum: whether it is on, and how many completed
      // responses at this checkpoint were told 5 (each holds it at 5).
      minimumDetail: minimumDetail(org.settings, currentRows),
      orgSampleSizeMet: orgScoreSampleSizeMet,
      dimensionsSampleSizeMet,
      employeeDimensionsSampleSizeMet,
      managerDimensionsSampleSizeMet,
      quadrants,
      managerLoad,
      dimensions,
      trend: trendRows,
      managers: managerOptions,
      managerFilter: {
        selectedManagerIds,
        includeManagerSelf,
      },
      coverage: {
        managerDataPresent: completedManagerResponses > 0,
        managerResponseCoveragePercent: round1(ratio(completedManagerResponses, completedTotal) * 100),
        employeeManagerAssignmentCoveragePercent: round1(
          ratio(employeeRowsWithManagerTag, completedEmployeeResponses) * 100
        ),
        employeeRowsMissingManagerAssignment: completedEmployeeResponses - employeeRowsWithManagerTag,
        managersWithComparableTeamSize,
        teamSuppressedManagerCount,
      },
      byManager,
      // Business-level comparison (Event mode Trend summary): per group at
      // every level, staff responses only, withheld below the floor.
      groupBreakdown: buildGroupBreakdown({
        completedRows,
        managers: managerOptions,
        levelLabels: normalizedGroupLevelLabelsFromSettings(org.settings),
        scoreRow: responseScoresOutOf40,
        quadrantFor: quadrantLabel,
        minSampleSize,
      }),
      sponsorshipAnalysis,
      perceptionGapAnalysis,
      scoreCardSignals,
      likelihoodSignal,
      quadrantSignal: { ...quadrantSignal, context: quadrantSignalContext },
      alerts: prioritizedAlerts.alerts,
      alertsOverflowCount: prioritizedAlerts.overflowCount,
      narrative: soWhat,
      soWhat,
      soWhatStatus,
      executiveSummary,
    });
  });

  router.post('/organizations/:id/pulse-trend-signals', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });

    const selectedTimepoint = String(req.body?.selectedTimepoint || '').trim().toLowerCase();
    const inputStages = Array.isArray(req.body?.stages) ? req.body.stages : [];
    const stages = inputStages
      .map((stage) => ({
        key: String(stage?.key || ''),
        label: String(stage?.label || ''),
        available: Boolean(stage?.available),
        adoptionScore: Number.isFinite(stage?.adoptionScore) ? stage.adoptionScore : null,
        sponsorshipScore: Number.isFinite(stage?.sponsorshipScore) ? stage.sponsorshipScore : null,
        quadrant: String(stage?.quadrant || '--'),
        receivedAvg: Number.isFinite(stage?.receivedAvg) ? stage.receivedAvg : null,
        capacityAvg: Number.isFinite(stage?.capacityAvg) ? stage.capacityAvg : null,
        loadBands: stage?.loadBands && typeof stage.loadBands === 'object' ? stage.loadBands : {},
        chainStates: stage?.chainStates && typeof stage.chainStates === 'object' ? stage.chainStates : {},
        dimensions: stage?.dimensions && typeof stage.dimensions === 'object'
          ? stage.dimensions
          : { employee: {}, manager: {} },
        employeeSponsorshipAvg: Number.isFinite(stage?.employeeSponsorshipAvg) ? stage.employeeSponsorshipAvg : null,
        managerSponsorshipAvg: Number.isFinite(stage?.managerSponsorshipAvg) ? stage.managerSponsorshipAvg : null,
        perceptionGap: Number.isFinite(stage?.perceptionGap) ? stage.perceptionGap : null,
        managerCohortWithheld: stage?.managerCohortWithheld === true,
      }))
      .filter((stage) => stage.key && stage.label);

    const result = await generatePulseTrendSignals({
      orgName: org.name,
      selectedTimepoint,
      stages,
    });

    res.json({
      source: result.source,
      signals: result.signals,
    });
  });

  router.post('/organizations/:id/pulse-handoff-link', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const pulseError = pulseNotAvailableError(org);
    if (pulseError) return res.status(403).json({ error: pulseError });

    const pulseBaseUrl = resolvePulseAppBaseUrl();
    if (!pulseBaseUrl) {
      return res.status(500).json({ error: 'Set PULSE_APP_URL or APP_URL to issue Rhythm Engine links' });
    }

    // Carries the caller's current MFA verification state across the
    // handoff so the Rhythm Engine session starts in the same state the
    // CRM session was already in -- fresh stays fresh, stale stays
    // stale, absent stays absent. See migration 085.
    const handoff = await createPulseHandoffToken({
      userId: req.user.id,
      organizationId: org.id,
      mfaVerifiedAt: req.user.mfaVerifiedAt || null,
    });
    // Deep links (e.g. straight to Configurations) used to land on the
    // Rhythm Engine home. Carry the requested page through, but only ever a
    // page inside this same client's Rhythm Engine, so the parameter can't
    // be turned into an open redirect.
    const nextPrefix = `/platform/clients/${org.id}/rhythm-engine`;
    const requestedNext = typeof req.body?.next === 'string' ? req.body.next.trim() : '';
    const next =
      requestedNext.startsWith(nextPrefix)
      && /^[A-Za-z0-9/_\-?=&#.%]*$/.test(requestedNext)
      && !requestedNext.includes('//')
        ? requestedNext
        : '';
    const url = `${pulseBaseUrl}/sso/exchange?handoff=${encodeURIComponent(handoff.token)}&orgId=${encodeURIComponent(org.id)}${
      next ? `&next=${encodeURIComponent(next)}` : ''
    }`;
    res.json({
      url,
      expiresAt: handoff.expiresAt,
    });
  });

  router.get('/organizations/:id/pulse-link-invites', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint);
    const duringSessionId = parsePulseInviteDuringSessionId(req.query?.duringSessionId);
    const duringSessionError = validatePulseInviteDuringSession(timepointPhase, duringSessionId);
    if (duringSessionError) return res.status(400).json({ error: duringSessionError });
    const rows = await PulseLinkInvite.listInvitesForOrg(req.params.id, { timepointPhase, duringSessionId });
    const dueDate = pulseInviteDueDateForScope(org.settings, timepointPhase, duringSessionId);
    res.json({ invites: rows.map(PulseLinkInvite.publicInviteRow), dueDate });
  });

  // Event mode: include or exclude respondents in bulk (soft, reversible).
  // Platform staff only, and only while Event mode is on for the client.
  router.post('/organizations/:id/pulse-link-invites/exclusion', async (req, res) => {
    if (req.user?.organizationKind !== 'platform') {
      return res.status(403).json({ error: 'Only platform staff can include or exclude respondents.' });
    }
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    if (!isEventModeActive(org)) {
      return res.status(409).json({ error: 'Turn on Event mode for this client to include or exclude respondents.' });
    }
    const inviteIds = Array.isArray(req.body?.inviteIds) ? req.body.inviteIds : [];
    if (inviteIds.length === 0 || inviteIds.length > 1000) {
      return res.status(400).json({ error: 'Choose between 1 and 1000 respondents.' });
    }
    if (typeof req.body?.excluded !== 'boolean') {
      return res.status(400).json({ error: 'excluded must be true or false.' });
    }
    const result = await PulseLinkInvite.setExcludedForInvitesInOrg(org.id, inviteIds, req.body.excluded);
    auditFromRequest(req)({
      action: AUDIT_ACTIONS.ORG_EVENT_MODE_RESPONDENT_EXCLUSION,
      targetType: 'organization',
      targetId: org.id,
      targetOrganizationId: org.id,
      metadata: { excluded: req.body.excluded, people: result.people },
    });
    res.json({ ok: true, excluded: req.body.excluded, people: result.people });
  });

  router.get('/organizations/:id/pulse-link-invites/templates', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint);
    const templateTimepointKey = normalizePulseInviteTemplateTimepointKey(timepointPhase);
    const duringSessionId = parsePulseInviteDuringSessionId(req.query?.duringSessionId);
    const duringSessionError = validatePulseInviteDuringSession(timepointPhase, duringSessionId);
    if (duringSessionError) return res.status(400).json({ error: duringSessionError });
    const platformOrg = await Organization.getOrganization(req.user.organizationId);
    res.json({
      templates: pulseInviteTemplatesPayload(org, platformOrg?.settings, templateTimepointKey, platformOrg?.name),
      timepoint: internalTimepointToPulseStage(templateTimepointKey),
      placeholders: PULSE_INVITE_TEMPLATE_PLACEHOLDERS,
    });
  });

  router.put('/organizations/:id/pulse-link-invites/templates', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint);
    const templateTimepointKey = normalizePulseInviteTemplateTimepointKey(timepointPhase);
    const duringSessionId = parsePulseInviteDuringSessionId(req.query?.duringSessionId);
    const duringSessionError = validatePulseInviteDuringSession(timepointPhase, duringSessionId);
    if (duringSessionError) return res.status(400).json({ error: duringSessionError });
    const audience = String(req.body?.audience || '')
      .trim()
      .toLowerCase();
    if (!PULSE_INVITE_TEMPLATE_AUDIENCES.has(audience)) {
      return res.status(400).json({ error: 'audience must be staff or manager' });
    }
    const subject = String(req.body?.subject || '').trim();
    if (!subject) return res.status(400).json({ error: 'subject is required' });
    if (subject.length > PULSE_INVITE_TEMPLATE_MAX_SUBJECT_LENGTH) {
      return res.status(400).json({
        error: `subject must be ${PULSE_INVITE_TEMPLATE_MAX_SUBJECT_LENGTH} characters or less`,
      });
    }

    const bodyHtml = String(req.body?.bodyHtml || '').trim();
    if (!bodyHtml) return res.status(400).json({ error: 'bodyHtml is required' });
    if (bodyHtml.length > PULSE_INVITE_TEMPLATE_MAX_BODY_LENGTH) {
      return res.status(400).json({
        error: `bodyHtml is too long (max ${PULSE_INVITE_TEMPLATE_MAX_BODY_LENGTH} chars)`,
      });
    }

    const existingTemplates =
      org.settings?.pulseInviteEmailTemplates && typeof org.settings.pulseInviteEmailTemplates === 'object'
        ? org.settings.pulseInviteEmailTemplates
        : {};
    const scopedTemplates = pulseInviteTemplateBucketByTimepoint(existingTemplates, templateTimepointKey);
    const updated = await Organization.updateOrganizationSettings(org.id, {
      pulseInviteEmailTemplates: {
        ...existingTemplates,
        [templateTimepointKey]: {
          ...scopedTemplates,
          [audience]: {
            subject,
            bodyHtml,
            updatedAt: new Date().toISOString(),
            updatedByUserId: req.user.id,
          },
        },
      },
    });
    if (!updated) return res.status(404).json({ error: 'Organization not found' });
    const platformOrg = await Organization.getOrganization(req.user.organizationId);
    res.json({
      templates: pulseInviteTemplatesPayload(updated, platformOrg?.settings, templateTimepointKey, platformOrg?.name),
      timepoint: internalTimepointToPulseStage(templateTimepointKey),
      placeholders: PULSE_INVITE_TEMPLATE_PLACEHOLDERS,
    });
  });

  router.post('/organizations/:id/pulse-link-invites/templates/reset-default', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint);
    const templateTimepointKey = normalizePulseInviteTemplateTimepointKey(timepointPhase);
    const duringSessionId = parsePulseInviteDuringSessionId(req.query?.duringSessionId);
    const duringSessionError = validatePulseInviteDuringSession(timepointPhase, duringSessionId);
    if (duringSessionError) return res.status(400).json({ error: duringSessionError });
    const audience = String(req.body?.audience || '')
      .trim()
      .toLowerCase();
    if (!PULSE_INVITE_TEMPLATE_AUDIENCES.has(audience)) {
      return res.status(400).json({ error: 'audience must be staff or manager' });
    }
    const platformOrg = await Organization.getOrganization(req.user.organizationId);
    const resetTemplate = pulseInviteDefaultTemplateFromSettings(
      platformOrg?.settings,
      audience,
      org.name,
      templateTimepointKey,
      platformOrg?.name
    );
    const existingTemplates =
      org.settings?.pulseInviteEmailTemplates && typeof org.settings.pulseInviteEmailTemplates === 'object'
        ? org.settings.pulseInviteEmailTemplates
        : {};
    const scopedTemplates = pulseInviteTemplateBucketByTimepoint(existingTemplates, templateTimepointKey);
    const updated = await Organization.updateOrganizationSettings(org.id, {
      pulseInviteEmailTemplates: {
        ...existingTemplates,
        [templateTimepointKey]: {
          ...scopedTemplates,
          [audience]: {
            subject: resetTemplate.subject,
            bodyHtml: resetTemplate.bodyHtml,
            updatedAt: new Date().toISOString(),
            updatedByUserId: req.user.id,
          },
        },
      },
    });
    if (!updated) return res.status(404).json({ error: 'Organization not found' });
    return res.json({
      templates: pulseInviteTemplatesPayload(updated, platformOrg?.settings, templateTimepointKey, platformOrg?.name),
      timepoint: internalTimepointToPulseStage(templateTimepointKey),
      placeholders: PULSE_INVITE_TEMPLATE_PLACEHOLDERS,
    });
  });

  router.get('/organizations/:id/pulse-link-invites/survey-start-templates', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint);
    const templateTimepointKey = normalizePulseInviteTemplateTimepointKey(timepointPhase);
    const duringSessionId = parsePulseInviteDuringSessionId(req.query?.duringSessionId);
    const duringSessionError = validatePulseInviteDuringSession(timepointPhase, duringSessionId);
    if (duringSessionError) return res.status(400).json({ error: duringSessionError });
    const platformOrg = await Organization.getOrganization(req.user.organizationId);
    return res.json({
      templates: pulseSurveyStartTemplatesPayload(org, platformOrg?.settings, templateTimepointKey),
      timepoint: internalTimepointToPulseStage(templateTimepointKey),
    });
  });

  router.put('/organizations/:id/pulse-link-invites/survey-start-templates', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint);
    const templateTimepointKey = normalizePulseInviteTemplateTimepointKey(timepointPhase);
    const duringSessionId = parsePulseInviteDuringSessionId(req.query?.duringSessionId);
    const duringSessionError = validatePulseInviteDuringSession(timepointPhase, duringSessionId);
    if (duringSessionError) return res.status(400).json({ error: duringSessionError });
    const audience = String(req.body?.audience || '')
      .trim()
      .toLowerCase();
    if (!PULSE_INVITE_TEMPLATE_AUDIENCES.has(audience)) {
      return res.status(400).json({ error: 'audience must be staff or manager' });
    }
    const bodyHtml = surveyStartBodyHtmlFromRequest(req.body);
    if (!stripHtmlToText(bodyHtml)) return res.status(400).json({ error: 'bodyHtml is required' });
    if (bodyHtml.length > PULSE_SURVEY_START_TEMPLATE_MAX_TEXT_LENGTH) {
      return res.status(400).json({
        error: `bodyHtml must be ${PULSE_SURVEY_START_TEMPLATE_MAX_TEXT_LENGTH} characters or less`,
      });
    }
    const existingTemplates =
      org.settings?.pulseInviteSurveyStartTemplates
      && typeof org.settings.pulseInviteSurveyStartTemplates === 'object'
        ? org.settings.pulseInviteSurveyStartTemplates
        : {};
    const scopedTemplates = pulseInviteTemplateBucketByTimepoint(existingTemplates, templateTimepointKey);
    const updated = await Organization.updateOrganizationSettings(org.id, {
      pulseInviteSurveyStartTemplates: {
        ...existingTemplates,
        [templateTimepointKey]: {
          ...scopedTemplates,
          [audience]: {
            bodyHtml,
            updatedAt: new Date().toISOString(),
            updatedByUserId: req.user.id,
          },
        },
      },
    });
    if (!updated) return res.status(404).json({ error: 'Organization not found' });
    const platformOrg = await Organization.getOrganization(req.user.organizationId);
    return res.json({
      templates: pulseSurveyStartTemplatesPayload(updated, platformOrg?.settings, templateTimepointKey),
      timepoint: internalTimepointToPulseStage(templateTimepointKey),
    });
  });

  router.post('/organizations/:id/pulse-link-invites/survey-start-templates/reset-default', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint);
    const templateTimepointKey = normalizePulseInviteTemplateTimepointKey(timepointPhase);
    const duringSessionId = parsePulseInviteDuringSessionId(req.query?.duringSessionId);
    const duringSessionError = validatePulseInviteDuringSession(timepointPhase, duringSessionId);
    if (duringSessionError) return res.status(400).json({ error: duringSessionError });
    const audience = String(req.body?.audience || '')
      .trim()
      .toLowerCase();
    if (!PULSE_INVITE_TEMPLATE_AUDIENCES.has(audience)) {
      return res.status(400).json({ error: 'audience must be staff or manager' });
    }
    const platformOrg = await Organization.getOrganization(req.user.organizationId);
    const resetTemplate = pulseSurveyStartDefaultTemplateFromSettings(
      platformOrg?.settings,
      audience,
      templateTimepointKey
    );
    const existingTemplates =
      org.settings?.pulseInviteSurveyStartTemplates
      && typeof org.settings.pulseInviteSurveyStartTemplates === 'object'
        ? org.settings.pulseInviteSurveyStartTemplates
        : {};
    const scopedTemplates = pulseInviteTemplateBucketByTimepoint(existingTemplates, templateTimepointKey);
    const updated = await Organization.updateOrganizationSettings(org.id, {
      pulseInviteSurveyStartTemplates: {
        ...existingTemplates,
        [templateTimepointKey]: {
          ...scopedTemplates,
          [audience]: {
            bodyHtml: resetTemplate.bodyHtml,
            updatedAt: new Date().toISOString(),
            updatedByUserId: req.user.id,
          },
        },
      },
    });
    if (!updated) return res.status(404).json({ error: 'Organization not found' });
    return res.json({
      templates: pulseSurveyStartTemplatesPayload(updated, platformOrg?.settings, templateTimepointKey),
      timepoint: internalTimepointToPulseStage(templateTimepointKey),
    });
  });

  router.post('/organizations/:id/pulse-link-invites/templates/send-test', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const audience = String(req.body?.audience || '')
      .trim()
      .toLowerCase();
    if (!PULSE_INVITE_TEMPLATE_AUDIENCES.has(audience)) {
      return res.status(400).json({ error: 'audience must be staff or manager' });
    }
    const subject = String(req.body?.subject || '').trim();
    if (!subject) return res.status(400).json({ error: 'subject is required' });
    if (subject.length > PULSE_INVITE_TEMPLATE_MAX_SUBJECT_LENGTH) {
      return res.status(400).json({
        error: `subject must be ${PULSE_INVITE_TEMPLATE_MAX_SUBJECT_LENGTH} characters or less`,
      });
    }

    const bodyHtml = String(req.body?.bodyHtml || '').trim();
    if (!bodyHtml) return res.status(400).json({ error: 'bodyHtml is required' });
    if (bodyHtml.length > PULSE_INVITE_TEMPLATE_MAX_BODY_LENGTH) {
      return res.status(400).json({
        error: `bodyHtml is too long (max ${PULSE_INVITE_TEMPLATE_MAX_BODY_LENGTH} chars)`,
      });
    }

    if (!isResendConfigured()) {
      return res.status(503).json({
        error: 'Email is not configured',
        details: 'Add RESEND_API_KEY in the server environment (e.g. Render → Environment).',
      });
    }
    const authUser = await User.findUserById(req.user.id);
    const targetEmail = String(authUser?.email || '')
      .trim()
      .toLowerCase();
    if (!targetEmail) {
      return res.status(400).json({ error: 'Your account does not have an email address for test sends.' });
    }
    const displayName = [
      authUser?.first_name,
      authUser?.last_name,
    ]
      .map((value) => String(value || '').trim())
      .filter(Boolean)
      .join(' ');
    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint);
    const duringSessionId = parsePulseInviteDuringSessionId(req.query?.duringSessionId);
    const duringSessionError = validatePulseInviteDuringSession(timepointPhase, duringSessionId);
    if (duringSessionError) return res.status(400).json({ error: duringSessionError });
    const pulseBaseUrl = resolvePulseAppBaseUrl();
    const inviteStage = internalTimepointToPulseStage(timepointPhase);
    const testLink = pulseBaseUrl
      ? `${pulseBaseUrl}/rhythm-engine/${inviteStage}/link/test-link`
      : `https://app.employeepulse.app/rhythm-engine/${inviteStage}/link/test-link`;
    const dueDate = pulseInviteDueDateForScope(org.settings, timepointPhase, duringSessionId);
    const testBranding = await practitionerInviteBranding(org);
    try {
      await sendPulseInviteEmail(targetEmail, displayName || 'Test recipient', testLink, org.name, {
        audience,
        subjectTemplate: subject,
        bodyTemplateHtml: bodyHtml,
        dueDate,
        contactInfo: org.report_contact,
        clientLogoFilename: org.company_logo_filename,
        clientLogoAlt: org.name,
        practitionerLogoFilename: testBranding.practitionerLogoFilename,
        practitionerName: testBranding.practitionerName,
        buttonColor: testBranding.practitionerColor || null,
        buttonTextColor: testBranding.practitionerTextColor || null,
      });
    } catch (e) {
      const details = String(e?.message || '').slice(0, 500);
      return res.status(500).json({
        error: 'Could not send test email',
        details:
          details ||
          'Check RESEND_API_KEY, RESEND_FROM_EMAIL (or EMAIL_FROM) domain verification, and Resend logs.',
      });
    }
    return res.json({ ok: true, to: targetEmail });
  });

  router.put('/organizations/:id/pulse-link-invites/due-date', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint);
    const duringSessionId = parsePulseInviteDuringSessionId(req.query?.duringSessionId);
    const duringSessionError = validatePulseInviteDuringSession(timepointPhase, duringSessionId);
    if (duringSessionError) return res.status(400).json({ error: duringSessionError });
    const dueDateValue = req.body?.dueDate;
    const dueDate = normalizeDateOnly(dueDateValue);
    if (dueDateValue != null && dueDateValue !== '' && !dueDate) {
      return res.status(400).json({ error: 'dueDate must be YYYY-MM-DD or empty' });
    }
    const scopeKey = pulseInviteScopeKey(timepointPhase, duringSessionId);
    if (!scopeKey) {
      return res.status(400).json({ error: 'Could not resolve due date scope' });
    }
    const dueDates = pulseInviteDueDatesFromSettings(org.settings);
    if (dueDate) dueDates[scopeKey] = dueDate;
    else delete dueDates[scopeKey];
    const updated = await Organization.updateOrganizationSettings(org.id, {
      pulseInviteDueDates: dueDates,
    });
    if (!updated) return res.status(404).json({ error: 'Organization not found' });
    return res.json({
      dueDate: pulseInviteDueDateForScope(updated.settings, timepointPhase, duringSessionId),
    });
  });

  router.post('/organizations/:id/pulse-link-invites/import', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const pulseImportError = pulseNotAvailableError(org);
    if (pulseImportError) return res.status(403).json({ error: pulseImportError });
    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint);
    const duringSessionId = parsePulseInviteDuringSessionId(req.query?.duringSessionId);
    const duringSessionError = validatePulseInviteDuringSession(timepointPhase, duringSessionId);
    if (duringSessionError) return res.status(400).json({ error: duringSessionError });
    const recipients = req.body?.recipients;
    if (!Array.isArray(recipients) || recipients.length === 0) {
      return res.status(400).json({ error: 'recipients must be a non-empty array' });
    }
    if (recipients.length > 2000) {
      return res.status(400).json({ error: 'Too many rows at once (max 2000)' });
    }
    const postLockedError = await postTimepointLockedError(org, timepointPhase);
    if (postLockedError) return res.status(409).json({ error: postLockedError, reason: 'post_not_triggered' });
    const allowUnassignedStaff = parseTruthyQueryBool(req.query?.allowUnassignedStaff);
    const expectedGroupLevelLabels = normalizedGroupLevelLabelsFromSettings(org.settings);
    // Respondents are placed in teams by business level; without levels every
    // one of them lands in "Unassigned" and the People/Manager views are
    // meaningless, so adding respondents waits until levels are set up.
    if (expectedGroupLevelLabels.length === 0) {
      return res.status(409).json({
        error: 'Set up this client\'s business levels before adding respondents.',
        reason: 'business_levels_required',
      });
    }
    const result = await upsertPulseInviteRecipients({
      organizationId: req.params.id,
      timepointPhase,
      duringSessionId,
      recipients,
      allowUnassignedStaff,
      expectedGroupLevelLabels,
    });
    res.json(result);
  });

  router.post('/organizations/:id/pulse-link-invites/repair-manager-role', async (req, res) => {
    const org = await assertClientOrganizationPlatformForUser(req.params.id, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });

    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint ?? req.body?.timepoint);
    const duringSessionId = parsePulseInviteDuringSessionId(req.query?.duringSessionId ?? req.body?.duringSessionId);
    const duringSessionError = validatePulseInviteDuringSession(timepointPhase, duringSessionId);
    if (duringSessionError) return res.status(400).json({ error: duringSessionError });
    const applyRepair = parseQueryBool(
      req.query?.apply,
      parseQueryBool(req.body?.apply, false)
    );

    const responseRows = await PulseLinkInvite.listStaffInviteResponseRowsForOrg(req.params.id, {
      timepointPhase,
      duringSessionId,
    });
    const candidates = collectStaffInvitesNeedingManagerRole(responseRows);

    if (!applyRepair) {
      return res.json({
        dryRun: true,
        timepoint: internalTimepointToPulseStage(timepointPhase),
        candidateCount: candidates.length,
        candidates,
      });
    }

    const updated = await PulseLinkInvite.promoteInvitesToManagerInOrg(
      candidates.map((candidate) => candidate.inviteId),
      req.params.id,
      { timepointPhase, duringSessionId }
    );
    return res.json({
      dryRun: false,
      timepoint: internalTimepointToPulseStage(timepointPhase),
      candidateCount: candidates.length,
      updatedCount: updated.length,
      updatedInviteIds: updated.map((row) => row.id),
    });
  });

  router.post('/organizations/:id/pulse-link-invites/:inviteId/send', async (req, res) => {
    const orgId = req.params.id;
    const org = await assertClientOrganizationPlatformForUser(orgId, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint);
    const duringSessionId = parsePulseInviteDuringSessionId(req.query?.duringSessionId);
    const duringSessionError = validatePulseInviteDuringSession(timepointPhase, duringSessionId);
    if (duringSessionError) return res.status(400).json({ error: duringSessionError });
    const postLockedError = await postTimepointLockedError(org, timepointPhase);
    if (postLockedError) return res.status(409).json({ error: postLockedError, reason: 'post_not_triggered' });
    const eventModeBlock = eventModeInviteBlock(org, timepointPhase);
    if (eventModeBlock) return res.status(409).json({ ...eventModeBlock, reason: 'event_mode_change_context_missing' });
    const invite = await PulseLinkInvite.getInviteInOrg(req.params.inviteId, orgId, {
      timepointPhase,
      duringSessionId,
    });
    if (!invite) return res.status(404).json({ error: 'Invite not found' });
    if (await PulseLinkInvite.inviteHasCompletedSurvey(invite.id)) {
      return res.status(409).json({
        error: 'Survey already completed',
        details: 'This recipient has finished the questionnaire. The link cannot be resent.',
      });
    }
    const baseUrl = resolvePulseAppBaseUrl();
    if (!baseUrl) {
      return res.status(500).json({ error: 'Set PULSE_APP_URL (or APP_URL/FRONTEND_ORIGIN fallback) to send invite emails' });
    }
    if (!isResendConfigured()) {
      return res.status(503).json({
        error: 'Email is not configured',
        details: 'Add RESEND_API_KEY in the server environment (e.g. Render → Environment).',
      });
    }
    const rotated = await PulseLinkInvite.rotateTokenAndMarkSent(invite.id, orgId);
    if (!rotated) return res.status(500).json({ error: 'Could not prepare invite link' });
    const inviteStage = internalTimepointToPulseStage(invite.timepoint_phase);
    const linkUrl = `${baseUrl}/rhythm-engine/${inviteStage}/link/${rotated.rawToken}`;
    const audience = invite.survey_role === 'manager' ? 'manager' : 'staff';
    const platformOrg = await Organization.getOrganization(req.user.organizationId);
    const templateTimepointKey = normalizePulseInviteTemplateTimepointKey(timepointPhase);
    const template = pulseInviteTemplateFromSettings(
      org.settings,
      audience,
      org.name,
      platformOrg?.settings,
      templateTimepointKey,
      platformOrg?.name
    );
    const dueDate = pulseInviteDueDateForScope(org.settings, timepointPhase, duringSessionId);
    // The email must promise the same minimum group size the survey will
    // show this person (see services/confidentialityMinimum.js).
    let minGroupSize = STANDARD_MINIMUM;
    if (smallOrgMinimumEnabled(org.settings)) {
      try {
        const session = await PulseSession.resolveSessionForPulseLink(org.id, audience, inviteStage, {
          allowCreate: false,
        });
        const rows = session ? await PulseLinkResponse.listResponsesForSession(session.id) : [];
        minGroupSize = minimumToPromise(
          org.settings,
          rows.filter((row) => String(row.invite_id) !== String(invite.id) && (row.stage || 'pre') === inviteStage)
        );
      } catch (e) {
        console.error('Could not work out the minimum group size for an invite; using the standard minimum:', e);
        minGroupSize = STANDARD_MINIMUM;
      }
    }
    const inviteTheme = isEventModeActive(org) ? brandTheme(org.settings?.eventMode) : null;
    const inviteBranding = await practitionerInviteBranding(org);
    try {
      await sendPulseInviteEmail(invite.email, invite.display_name, linkUrl, org.name, {
        audience,
        subjectTemplate: template.subject,
        bodyTemplateHtml: template.bodyHtml,
        dueDate,
        contactInfo: org.report_contact,
        clientLogoFilename: org.company_logo_filename,
        clientLogoAlt: org.name,
        minGroupSize,
        practitionerLogoFilename: inviteBranding.practitionerLogoFilename,
        practitionerName: inviteBranding.practitionerName,
        // Event mode colours win; otherwise the Practitioner's colour.
        buttonColor: inviteTheme?.primaryColor || inviteBranding.practitionerColor || null,
        buttonTextColor: inviteTheme?.onPrimary || inviteBranding.practitionerTextColor || null,
      });
    } catch (e) {
      console.error('Rhythm Engine link invite send failed:', e);
      const details = String(e?.message || '').slice(0, 500);
      return res.status(500).json({
        error: 'Could not send email',
        details:
          details ||
          'Check RESEND_API_KEY, RESEND_FROM_EMAIL (or EMAIL_FROM) domain verification, and Resend logs.',
      });
    }
    res.json({ ok: true, invite: PulseLinkInvite.publicInviteRow(rotated.row) });
  });

  router.delete('/organizations/:id/pulse-link-invites', async (req, res) => {
    const orgId = req.params.id;
    const org = await assertClientOrganizationPlatformForUser(orgId, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint);
    const duringSessionId = parsePulseInviteDuringSessionId(req.query?.duringSessionId);
    const duringSessionError = validatePulseInviteDuringSession(timepointPhase, duringSessionId);
    if (duringSessionError) return res.status(400).json({ error: duringSessionError });

    const inviteRows = await PulseLinkInvite.listInvitesForOrg(orgId, {
      timepointPhase,
      duringSessionId,
    });
    const completedInviteIds = new Set(
      inviteRows
        .filter((row) => row?.survey_completed_at)
        .map((row) => row.id)
    );
    const deletableRows = inviteRows.filter((row) => !completedInviteIds.has(row.id));

    let deletedCount = 0;
    for (const invite of deletableRows) {
      const ok = await PulseLinkInvite.deleteInviteInOrg(invite.id, orgId, {
        timepointPhase,
        duringSessionId,
      });
      if (ok) deletedCount += 1;
    }

    return res.json({
      ok: true,
      total: inviteRows.length,
      deletedCount,
      skippedCompletedCount: completedInviteIds.size,
    });
  });

  router.delete('/organizations/:id/pulse-link-invites/:inviteId', async (req, res) => {
    const orgId = req.params.id;
    const org = await assertClientOrganizationPlatformForUser(orgId, req.user);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    const timepointPhase = parsePulseInviteTimepoint(req.query?.timepoint);
    const duringSessionId = parsePulseInviteDuringSessionId(req.query?.duringSessionId);
    const duringSessionError = validatePulseInviteDuringSession(timepointPhase, duringSessionId);
    if (duringSessionError) return res.status(400).json({ error: duringSessionError });
    const invite = await PulseLinkInvite.getInviteInOrg(req.params.inviteId, orgId, {
      timepointPhase,
      duringSessionId,
    });
    if (!invite) return res.status(404).json({ error: 'Invite not found' });
    if (await PulseLinkInvite.inviteHasCompletedSurvey(invite.id)) {
      return res.status(409).json({
        error: 'Survey already completed',
        details: 'This recipient has finished the questionnaire. They cannot be removed from the list.',
      });
    }
    const ok = await PulseLinkInvite.deleteInviteInOrg(invite.id, orgId, {
      timepointPhase,
      duringSessionId,
    });
    if (!ok) return res.status(404).json({ error: 'Invite not found' });
    res.status(204).end();
  });
}
