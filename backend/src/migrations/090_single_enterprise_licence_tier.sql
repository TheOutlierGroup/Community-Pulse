-- Retire the Enterprise Mid / Large / Unlimited licence sizes in favour of
-- a single 'enterprise' tier, and make each tier's standard limits its
-- maximums (no unlimited option):
--   enterprise:   10 admin users, 12 assessments, 250 respondents/assessment
--   practitioner: 20 admin users, 24 assessments, 500 respondents/assessment

ALTER TABLE licence_config DROP CONSTRAINT IF EXISTS licence_config_tier_check;

UPDATE licence_config
   SET licence_tier = 'enterprise',
       updated_at = NOW()
 WHERE licence_tier IN ('enterprise_mid', 'enterprise_large', 'enterprise_unlimited');

-- Practitioner rows still on the old standard (5 / 4 / 50) move up to the
-- new standard. Rows with hand-set values keep them unless over the max.
UPDATE licence_config
   SET admin_user_limit = 20,
       assessments_included = 24,
       respondent_cap_per_assessment = 500,
       updated_at = NOW()
 WHERE licence_tier = 'practitioner'
   AND admin_user_limit = 5
   AND assessments_included = 4
   AND respondent_cap_per_assessment = 50;

-- Clamp every row to its tier maximum; 0 assessments and a NULL respondent
-- cap were the "unlimited" markers and become the maximum.
UPDATE licence_config
   SET admin_user_limit = LEAST(admin_user_limit, CASE licence_tier WHEN 'practitioner' THEN 20 ELSE 10 END),
       assessments_included = CASE
         WHEN assessments_included IS NULL OR assessments_included = 0
              OR assessments_included > CASE licence_tier WHEN 'practitioner' THEN 24 ELSE 12 END
           THEN CASE licence_tier WHEN 'practitioner' THEN 24 ELSE 12 END
         ELSE assessments_included
       END,
       respondent_cap_per_assessment = CASE
         WHEN respondent_cap_per_assessment IS NULL
              OR respondent_cap_per_assessment > CASE licence_tier WHEN 'practitioner' THEN 500 ELSE 250 END
           THEN CASE licence_tier WHEN 'practitioner' THEN 500 ELSE 250 END
         ELSE respondent_cap_per_assessment
       END,
       updated_at = NOW()
 WHERE admin_user_limit > CASE licence_tier WHEN 'practitioner' THEN 20 ELSE 10 END
    OR assessments_included IS NULL
    OR assessments_included = 0
    OR assessments_included > CASE licence_tier WHEN 'practitioner' THEN 24 ELSE 12 END
    OR respondent_cap_per_assessment IS NULL
    OR respondent_cap_per_assessment > CASE licence_tier WHEN 'practitioner' THEN 500 ELSE 250 END;

ALTER TABLE licence_config
  ADD CONSTRAINT licence_config_tier_check
  CHECK (licence_tier IN ('practitioner', 'enterprise'));
