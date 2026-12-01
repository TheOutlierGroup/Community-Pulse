import { BUSINESS_UNIT_BADGE_CLASS } from '../config/crmConstants.js';

export const CLIENT_SERVICE_PULSE = 'pulse';
export const CLIENT_SERVICE_OTHER = 'other';
export const CLIENT_SERVICE_HUMAN_AI = 'human-ai';
export const CLIENT_SERVICE_ADOPTION_ACCELERATOR = 'adoption-accelerator';
export const CLIENT_SERVICE_PROJECT_RESOURCES = 'project-resources';
export const CLIENT_SERVICE_OG_SKATE_AUDIT = 'og-skate-audit';
export const CLIENT_SERVICE_OG_SKATE_STRATEGY = 'og-skate-strategy';
export const CLIENT_SERVICE_OG_SKATE_COMMUNITY_ENGAGEMENT = 'og-skate-community-engagement';
export const CLIENT_SERVICE_OG_SKATE_OTHER = 'og-skate-other';
export const CLIENT_SERVICE_LICENSEE = 'rhythm-engine-licensee';
export const CLIENT_SERVICE_ET_INC = 'et-inc';

export const CLIENT_SERVICE_OPTIONS = [
  { id: CLIENT_SERVICE_PULSE, label: 'Rhythm Engine' },
  { id: CLIENT_SERVICE_LICENSEE, label: 'Rhythm Engine Licensee' },
  { id: CLIENT_SERVICE_OTHER, label: 'Other' },
  { id: CLIENT_SERVICE_HUMAN_AI, label: 'AI-Human Workforce Design' },
  { id: CLIENT_SERVICE_ADOPTION_ACCELERATOR, label: 'Adoption Accelerator' },
  { id: CLIENT_SERVICE_PROJECT_RESOURCES, label: 'Project Resources' },
  { id: CLIENT_SERVICE_OG_SKATE_AUDIT, label: 'Outlier Skate - Audit' },
  { id: CLIENT_SERVICE_OG_SKATE_STRATEGY, label: 'Outlier Skate - Strategy' },
  { id: CLIENT_SERVICE_OG_SKATE_COMMUNITY_ENGAGEMENT, label: 'Outlier Skate - Community Engagement' },
  { id: CLIENT_SERVICE_OG_SKATE_OTHER, label: 'Outlier Skate - Other' },
  { id: CLIENT_SERVICE_ET_INC, label: 'ET Inc' },
];

const LOCKED_CLIENT_SERVICES = [
  {
    id: CLIENT_SERVICE_PULSE,
    name: 'Rhythm Engine',
  },
  {
    id: CLIENT_SERVICE_LICENSEE,
    name: 'Rhythm Engine Licensee',
  },
  {
    id: CLIENT_SERVICE_OTHER,
    name: 'Other',
  },
];

function normalizeServiceId(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function titleCaseFromId(id) {
  return String(id || '')
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function normalizeSettings(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  return {};
}

export function normalizeServiceCatalog(rawCatalog, { fallbackToDefaults = true } = {}) {
  const source = Array.isArray(rawCatalog) ? rawCatalog : [];
  const fallback = CLIENT_SERVICE_OPTIONS.map((service) => ({
    id: service.id,
    name: service.label,
  }));
  const input = source.length ? source : fallbackToDefaults ? fallback : [];
  const usedIds = new Set();
  const out = [];

  for (const service of input) {
    const isObject = service && typeof service === 'object' && !Array.isArray(service);
    const rawId = isObject ? service.id : '';
    const rawName = isObject ? (service.name ?? service.label) : service;
    const baseId = normalizeServiceId(rawId || rawName);
    const name = String(rawName || '').trim() || titleCaseFromId(baseId);
    if (!baseId || !name) continue;
    let nextId = baseId;
    let dedupeIndex = 2;
    while (usedIds.has(nextId)) {
      nextId = `${baseId}-${dedupeIndex}`;
      dedupeIndex += 1;
    }
    usedIds.add(nextId);
    out.push({ id: nextId, name });
  }

  const seeded = out.length > 0 ? out : fallbackToDefaults ? fallback : [];
  const lockedServiceIds = new Set(LOCKED_CLIENT_SERVICES.map((service) => service.id));
  const withoutLocked = seeded.filter((service) => !lockedServiceIds.has(service.id));
  return [...LOCKED_CLIENT_SERVICES, ...withoutLocked];
}

export function normalizeServices(rawSettings, allowedServiceIds = null) {
  const settings = normalizeSettings(rawSettings);
  const hasExplicitServices = Array.isArray(settings.services);
  const services = hasExplicitServices ? settings.services : [];
  const allowed =
    allowedServiceIds instanceof Set
      ? allowedServiceIds
      : Array.isArray(allowedServiceIds)
        ? new Set(allowedServiceIds.map((id) => normalizeServiceId(id)).filter(Boolean))
        : null;
  const out = [];
  for (const service of services) {
    const id = normalizeServiceId(service);
    if (!id || (allowed && !allowed.has(id)) || out.includes(id)) continue;
    out.push(id);
  }

  // Back-compat for orgs that only used pulseEnabled before services existed.
  if (!hasExplicitServices && out.length === 0 && settings.pulseEnabled === true) {
    out.push(CLIENT_SERVICE_PULSE);
  }
  return out;
}

export function hasService(rawSettings, serviceId) {
  const id = normalizeServiceId(serviceId);
  if (!id) return false;
  return normalizeServices(rawSettings).includes(id);
}

// A Guided client: standalone client org running Rhythm Engine on the
// Guided (standard) portal. Outlier runs it, so its users never sign in.
// Mirrors isGuidedRhythmEngineClient in backend/src/services/clientServices.js.
export function isGuidedRhythmEngineClient(org) {
  if (!org || org.kind !== 'client' || org.parent_organization_id) return false;
  if (!hasService(org.settings, CLIENT_SERVICE_PULSE)) return false;
  const tier = String(org.settings?.clientPortalTier || '').trim().toLowerCase();
  return tier !== 'enterprise';
}

export function userHasService(user, serviceId) {
  const id = normalizeServiceId(serviceId);
  if (!id) return false;
  return normalizeServices({ services: user?.enabledServices }).includes(id);
}

// Mirrors the Business Unit colour convention onto Client services, so the
// two read as one system (e.g. Project Resources uses the same accent as
// Outlier Core, since it's the CRM-to-Client naming counterpart — see
// utils/prospectPromotion.js). Purely a display concern: separate from
// backend services/clientServices.js's CLIENT_SERVICE_TO_BUSINESS_UNIT,
// which drives Basic-tier visibility scoping and intentionally leaves some
// services unmapped for that purpose.
const CLIENT_SERVICE_BADGE_CLASS = {
  [CLIENT_SERVICE_PULSE]: BUSINESS_UNIT_BADGE_CLASS['Rhythm Engine'],
  [CLIENT_SERVICE_LICENSEE]: BUSINESS_UNIT_BADGE_CLASS['Rhythm Engine'],
  [CLIENT_SERVICE_HUMAN_AI]: BUSINESS_UNIT_BADGE_CLASS['AI-Human Workforce Design'],
  [CLIENT_SERVICE_ADOPTION_ACCELERATOR]: BUSINESS_UNIT_BADGE_CLASS['Adoption Accelerator'],
  [CLIENT_SERVICE_PROJECT_RESOURCES]: BUSINESS_UNIT_BADGE_CLASS['Outlier Core'],
  [CLIENT_SERVICE_OG_SKATE_AUDIT]: BUSINESS_UNIT_BADGE_CLASS['Outlier Skate'],
  [CLIENT_SERVICE_OG_SKATE_STRATEGY]: BUSINESS_UNIT_BADGE_CLASS['Outlier Skate'],
  [CLIENT_SERVICE_OG_SKATE_COMMUNITY_ENGAGEMENT]: BUSINESS_UNIT_BADGE_CLASS['Outlier Skate'],
  [CLIENT_SERVICE_OG_SKATE_OTHER]: BUSINESS_UNIT_BADGE_CLASS['Outlier Skate'],
  [CLIENT_SERVICE_ET_INC]: BUSINESS_UNIT_BADGE_CLASS['ET Inc'],
};

export function clientServiceBadgeClass(serviceId) {
  const id = normalizeServiceId(serviceId);
  return CLIENT_SERVICE_BADGE_CLASS[id] || 'badge';
}

export function clientServiceNameById(serviceId, serviceCatalog = null) {
  const id = normalizeServiceId(serviceId);
  if (!id) return '';
  const catalog = normalizeServiceCatalog(serviceCatalog);
  const known = catalog.find((service) => service.id === id);
  if (known) return known.name;
  return titleCaseFromId(id);
}
