ALTER TABLE `Payment`
  ADD COLUMN `refund_processing_status` ENUM('QUEUED','PROCESSING','RETRYABLE','AWAITING_CONFIRMATION','MANUAL_REVIEW','COMPLETED') NULL,
  ADD COLUMN `refund_claimed_until` DATETIME(3) NULL,
  ADD COLUMN `refund_attempt_count` INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN `refund_next_attempt_at` DATETIME(3) NULL;

CREATE INDEX `Payment_type_refund_processing_status_refund_next_attempt_at_idx`
  ON `Payment`(`type`, `refund_processing_status`, `refund_next_attempt_at`);
