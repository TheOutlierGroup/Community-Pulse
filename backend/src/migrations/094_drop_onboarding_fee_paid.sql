-- The "Onboarding fee paid" flag was recorded on the licence but drove
-- nothing. Removed from the product.
ALTER TABLE licence_config DROP COLUMN IF EXISTS onboarding_fee_paid;
