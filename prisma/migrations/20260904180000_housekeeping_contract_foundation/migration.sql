-- Phase 9.2: record the first start and completion instants without
-- fabricating history for existing HousekeepingTask rows.
ALTER TABLE `HousekeepingTask`
    ADD COLUMN `started_at` DATETIME(3) NULL,
    ADD COLUMN `completed_at` DATETIME(3) NULL;
