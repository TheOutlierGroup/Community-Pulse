-- Guided clients do not sign in: Outlier runs Rhythm Engine for them.
-- Turn off login for every user of a Guided client and expire any
-- outstanding invitations to one.
--
-- Guided = standalone client (no parent) with Rhythm Engine on and a
-- portal tier other than 'enterprise'.

WITH guided AS (
  SELECT o.id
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
)
UPDATE users
   SET login_enabled = FALSE
 WHERE organization_id IN (SELECT id FROM guided)
   AND login_enabled = TRUE;

UPDATE invites
   SET expires_at = NOW()
 WHERE used_at IS NULL
   AND expires_at > NOW()
   AND organization_id IN (
     SELECT o.id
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
   );
