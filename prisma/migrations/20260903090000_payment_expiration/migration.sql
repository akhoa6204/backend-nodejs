-- Persist the deadline used by the Payment expiration scheduler. REFUND rows
-- intentionally have no customer-settlement deadline.
ALTER TABLE `Payment`
    ADD COLUMN `expired_at` DATETIME(3) NULL;

UPDATE `Payment`
SET `expired_at` = DATE_ADD(`created_at`, INTERVAL 15 MINUTE)
WHERE `status` = 'PENDING'
  AND `type` <> 'REFUND'
  AND `expired_at` IS NULL;

CREATE INDEX `Payment_status_expired_at_idx`
    ON `Payment`(`status`, `expired_at`);
