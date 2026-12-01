-- Benchmark access was recorded on the licence but never unlocked
-- anything. Removed from the product.
ALTER TABLE licence_config DROP COLUMN IF EXISTS benchmark_access;
