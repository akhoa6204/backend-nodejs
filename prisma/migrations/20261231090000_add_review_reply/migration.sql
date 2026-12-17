-- Hotel reply to a guest review
ALTER TABLE `Review`
  ADD COLUMN `reply` TEXT NULL,
  ADD COLUMN `replied_at` DATETIME(3) NULL,
  ADD COLUMN `replied_by_id` INTEGER NULL;
