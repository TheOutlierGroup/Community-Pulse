-- Practitioner licences become a pool shared across their sub-licences
-- (downstream clients). New Practitioner defaults (raisable per licence):
--   50 admin users (Practitioner org + all sub-licence clients),
--   64 assessments, 2000 respondents in total.
--
-- respondent_pool is a total across every sub-licence assessment; the
-- per-assessment respondent_cap_per_assessment no longer applies to
-- Practitioner licences (Enterprise / Guided keep it).

ALTER TABLE licence_config
  ADD COLUMN IF NOT EXISTS respondent_pool INTEGER;

ALTER TABLE licence_config DROP CONSTRAINT IF EXISTS licence_config_respondent_pool_positive;
ALTER TABLE licence_config
  ADD CONSTRAINT licence_config_respondent_pool_positive
  CHECK (respondent_pool IS NULL OR respondent_pool >= 1);

-- Raise every Practitioner to at least the new defaults; nobody is cut
-- back. 0 assessments (legacy unlimited) and a NULL respondent cap
-- (unlimited) stay unlimited.
UPDATE licence_config
   SET admin_user_limit = GREATEST(admin_user_limit, 50),
       assessments_included = CASE
         WHEN assessments_included = 0 THEN 0
         ELSE GREATEST(assessments_included, 64)
       END,
       respondent_pool = CASE
         WHEN respondent_cap_per_assessment IS NULL THEN NULL
         ELSE GREATEST(respondent_cap_per_assessment, 2000)
       END,
       respondent_cap_per_assessment = NULL,
       updated_at = NOW()
 WHERE licence_tier = 'practitioner';
