-- Event mode: a respondent can be excluded (soft, reversible) so they drop
-- out of every dashboard count, invited total and report without deleting
-- their prefilled answers. Applied to every timepoint row with the same
-- email in the organisation, so a person is either in or out everywhere.
ALTER TABLE pulse_link_invites
  ADD COLUMN IF NOT EXISTS excluded_at TIMESTAMPTZ;
