-- Retire the Enterprise Mid / Large / Unlimited licence sizes in favour of
-- a single 'enterprise' tier. New standard (default) limits, which admins
-- can still raise or lower per licence:
--   enterprise:   10 admin users, 12 assessments, 250 respondents/assessment
--   practitioner: 20 admin users, 24 assessments, 500 respondents/assessment
--
-- Existing rows keep their current caps (former Large / Unlimited licences
-- are not cut back); only the tier label changes.

ALTER TABLE licence_config DROP CONSTRAINT IF EXISTS licence_config_tier_check;

UPDATE licence_config
   SET licence_tier = 'enterprise',
       updated_at = NOW()
 WHERE licence_tier IN ('enterprise_mid', 'enterprise_large', 'enterprise_unlimited');

-- Practitioner rows still on the old standard (5 / 4 / 50) move up to the
-- new standard. Rows with hand-set values are left alone.
UPDATE licence_config
   SET admin_user_limit = 20,
       assessments_included = 24,
       respondent_cap_per_assessment = 500,
       updated_at = NOW()
 WHERE licence_tier = 'practitioner'
   AND admin_user_limit = 5
   AND assessments_included = 4
   AND respondent_cap_per_assessment = 50;

ALTER TABLE licence_config
  ADD CONSTRAINT licence_config_tier_check
  CHECK (licence_tier IN ('practitioner', 'enterprise'));
