-- These indexes assist the existing case-insensitive contains search.
-- Leave search functional on PostgreSQL installations without pg_trgm.
DO $migration$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_trgm') THEN
    RAISE NOTICE 'pg_trgm is unavailable; order search will use existing indexes';
    RETURN;
  END IF;

  BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'Cannot install pg_trgm; order search will use existing indexes';
    RETURN;
  END;

  CREATE INDEX IF NOT EXISTS "WorkOrder_code_trgm_idx" ON "WorkOrder" USING gin (code gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS "WorkOrder_notes_trgm_idx" ON "WorkOrder" USING gin (notes gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS "Device_model_trgm_idx" ON "Device" USING gin (model gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS "Customer_name_trgm_idx" ON "Customer" USING gin (name gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS "WorkOrderItem_project_trgm_idx" ON "WorkOrderItem" USING gin (project gin_trgm_ops);
END
$migration$;
