-- Guided clients (platform-run Rhythm Engine clients without Enterprise
-- self-service) get their own licence tier with the same default limits as
-- Enterprise: 10 admin users, 12 assessments, 250 respondents/assessment.
-- These are defaults; admins can raise them per licence.

ALTER TABLE licence_config DROP CONSTRAINT IF EXISTS licence_config_tier_check;
ALTER TABLE licence_config
  ADD CONSTRAINT licence_config_tier_check
  CHECK (licence_tier IN ('practitioner', 'enterprise', 'guided'));

-- Backfill: every existing standalone Guided client with Rhythm Engine on
-- and no licence yet gets a Guided licence at the default limits, starting
-- with 0 assessments consumed.
INSERT INTO licence_config (
  organization_id,
  licence_tier,
  status,
  admin_user_limit,
  assessments_included,
  respondent_cap_per_assessment
)
SELECT o.id, 'guided', 'active', 10, 12, 250
  FROM organizations o
 WHERE o.kind = 'client'
   AND o.parent_organization_id IS NULL
   AND LOWER(COALESCE(o.settings->>'clientPortalTier', 'standard')) <> 'enterprise'
   AND (
     (jsonb_typeof(o.settings->'services') = 'array' AND EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(o.settings->'services') AS svc
         WHERE LOWER(TRIM(svc)) = 'pulse'
     ))
     OR (o.settings->'services' IS NULL AND o.settings->>'pulseEnabled' = 'true')
   )
   AND NOT EXISTS (
     SELECT 1 FROM licence_config lc WHERE lc.organization_id = o.id
   );
