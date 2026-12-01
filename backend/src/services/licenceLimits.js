import { query } from '../config/database.js';
import * as Organization from '../models/Organization.js';
import * as LicenseConfig from '../models/LicenseConfig.js';

/**
 * Shared licence-limit checks.
 *
 * A Practitioner (licensee) licence is a pool shared across its
 * sub-licences (downstream client orgs):
 *   - admin users: the Practitioner org's admins plus every sub-licence
 *     client's admins count against one admin_user_limit;
 *   - respondents: completed responses across every assessment run for
 *     every sub-licence client count against one respondent_pool;
 *   - assessments: already pooled via assessments_consumed (assessmentMeter).
 *
 * Enterprise and Guided licences cover a single client org: admins are
 * counted in that org only and respondents are capped per assessment.
 */

/**
 * Resolves which org's licence governs `orgOrId`: the org's own licence
 * row if it has one, otherwise its parent Practitioner's. Returns
 * { owner, config } or null when no licence applies.
 */
export async function licenceOwnerForOrg(orgOrId) {
  const org = typeof orgOrId === 'string' ? await Organization.getOrganization(orgOrId) : orgOrId;
  if (!org) return null;
  const own = await LicenseConfig.getForOrganization(org.id);
  if (own) return { owner: org, config: own };
  if (org.kind === 'client' && org.parent_organization_id) {
    const parent = await Organization.getOrganization(org.parent_organization_id);
    if (parent && parent.kind === 'licensee') {
      const config = await LicenseConfig.getForOrganization(parent.id);
      if (config) return { owner: parent, config };
    }
  }
  return null;
}

/** Active admins counted against `owner`'s licence. */
export async function countAdminsForLicence(owner) {
  if (!owner) return 0;
  if (owner.kind === 'licensee') {
    const { rows } = await query(
      `SELECT COUNT(*)::int AS c
         FROM users u
         JOIN organizations o ON o.id = u.organization_id
        WHERE u.role = 'admin'
          AND u.deactivated_at IS NULL
          AND (o.id = $1 OR (o.parent_organization_id = $1 AND o.kind = 'client'))`,
      [owner.id]
    );
    return rows[0]?.c ?? 0;
  }
  const { rows } = await query(
    `SELECT COUNT(*)::int AS c FROM users
      WHERE organization_id = $1 AND role = 'admin' AND deactivated_at IS NULL`,
    [owner.id]
  );
  return rows[0]?.c ?? 0;
}

/**
 * Returns null when one more admin may be added to `orgOrId`, otherwise
 * { status: 402, error }. Counts across the whole Practitioner pool when
 * the org sits under (or is) a Practitioner.
 */
export async function checkAdminLimit(orgOrId, { adding = 1 } = {}) {
  const resolved = await licenceOwnerForOrg(orgOrId);
  if (!resolved) return null;
  const { owner, config } = resolved;
  if (config.admin_user_limit == null) return null;
  const current = await countAdminsForLicence(owner);
  if (current + adding > config.admin_user_limit) {
    const shared = owner.kind === 'licensee' ? ', shared across all of this Practitioner\'s clients' : '';
    return {
      status: 402,
      error: `Admin user limit reached for this licence (${config.admin_user_limit}${shared}). Contact Outlier to raise the limit.`,
    };
  }
  return null;
}

function poolWindowStart(config) {
  return config?.contract_start ? new Date(config.contract_start).toISOString() : null;
}

/**
 * Completed respondents across every assessment run for a Practitioner's
 * sub-licence clients, from the contract start (or all time when unset).
 */
export async function countRespondentsForLicensee(licenseeId, sinceIso = null) {
  const { rows } = await query(
    `SELECT COALESCE(SUM(c), 0)::int AS total FROM (
       SELECT COUNT(*) AS c
         FROM employee_responses er
         JOIN pulse_sessions ps ON ps.id = er.session_id
         JOIN organizations o ON o.id = ps.organization_id
        WHERE o.parent_organization_id = $1 AND o.kind = 'client'
          AND er.completed_at IS NOT NULL
          AND ($2::timestamptz IS NULL OR er.completed_at >= $2::timestamptz)
       UNION ALL
       SELECT COUNT(*) AS c
         FROM pulse_link_responses pr
         JOIN pulse_sessions ps ON ps.id = pr.session_id
         JOIN organizations o ON o.id = ps.organization_id
        WHERE o.parent_organization_id = $1 AND o.kind = 'client'
          AND pr.completed_at IS NOT NULL
          AND ($2::timestamptz IS NULL OR pr.completed_at >= $2::timestamptz)
     ) t`,
    [licenseeId, sinceIso]
  );
  return rows[0]?.total ?? 0;
}

/**
 * Respondent-pool gate for a new respondent on `client`'s assessment.
 * Returns { ok: true } when no pool applies or there is room, otherwise
 * { ok: false, pool, used }.
 */
export async function checkRespondentPoolForClient(client) {
  if (!client || client.kind !== 'client' || !client.parent_organization_id) return { ok: true };
  const parent = await Organization.getOrganization(client.parent_organization_id);
  if (!parent || parent.kind !== 'licensee') return { ok: true };
  const config = await LicenseConfig.getForOrganization(parent.id);
  if (!config || config.respondent_pool == null) return { ok: true };
  const used = await countRespondentsForLicensee(parent.id, poolWindowStart(config));
  if (used >= config.respondent_pool) return { ok: false, pool: config.respondent_pool, used };
  return { ok: true, pool: config.respondent_pool, used };
}

/**
 * Practitioner licence usage: pooled totals against the limits plus a
 * per-sub-licence breakdown, for the Practitioner's own Licence usage view
 * and for Outlier admins.
 */
export async function getPractitionerLicenceUsage(licenseeId) {
  const licensee = await Organization.getOrganization(licenseeId);
  if (!licensee || licensee.kind !== 'licensee') return null;
  const config = await LicenseConfig.getForOrganization(licensee.id);
  const since = poolWindowStart(config);

  const { rows: clientRows } = await query(
    `SELECT o.id, o.name,
            (SELECT COUNT(*)::int FROM users u
              WHERE u.organization_id = o.id AND u.role = 'admin' AND u.deactivated_at IS NULL) AS admins,
            (SELECT COALESCE(SUM(ace.assessments_charged), 0)::int FROM assessment_consumption_events ace
              WHERE ace.licensee_organization_id = $1 AND ace.client_organization_id = o.id
                AND ($2::timestamptz IS NULL OR ace.created_at >= $2::timestamptz)) AS assessments,
            (SELECT COUNT(*)::int FROM employee_responses er
               JOIN pulse_sessions ps ON ps.id = er.session_id
              WHERE ps.organization_id = o.id AND er.completed_at IS NOT NULL
                AND ($2::timestamptz IS NULL OR er.completed_at >= $2::timestamptz))
          + (SELECT COUNT(*)::int FROM pulse_link_responses pr
               JOIN pulse_sessions ps ON ps.id = pr.session_id
              WHERE ps.organization_id = o.id AND pr.completed_at IS NOT NULL
                AND ($2::timestamptz IS NULL OR pr.completed_at >= $2::timestamptz)) AS respondents
       FROM organizations o
      WHERE o.parent_organization_id = $1 AND o.kind = 'client'
      ORDER BY LOWER(o.name)`,
    [licensee.id, since]
  );
  const { rows: ownRows } = await query(
    `SELECT COUNT(*)::int AS c FROM users
      WHERE organization_id = $1 AND role = 'admin' AND deactivated_at IS NULL`,
    [licensee.id]
  );
  const practitionerAdmins = ownRows[0]?.c ?? 0;
  const clients = clientRows.map((r) => ({
    organizationId: r.id,
    name: r.name,
    admins: r.admins,
    assessments: r.assessments,
    respondents: r.respondents,
  }));
  const sum = (key) => clients.reduce((acc, c) => acc + (c[key] || 0), 0);
  return {
    organizationId: licensee.id,
    organizationName: licensee.name,
    periodStart: since,
    limits: {
      adminUserLimit: config?.admin_user_limit ?? null,
      // 0 is the legacy "unlimited" marker.
      assessmentsIncluded: config?.assessments_included || null,
      respondentPool: config?.respondent_pool ?? null,
    },
    totals: {
      admins: practitionerAdmins + sum('admins'),
      practitionerAdmins,
      assessments: config?.assessments_consumed ?? sum('assessments'),
      respondents: sum('respondents'),
    },
    clients,
  };
}
