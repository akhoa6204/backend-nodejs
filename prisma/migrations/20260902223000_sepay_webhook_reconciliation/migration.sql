-- Phase 7.2: provider identity and receipt timestamp for atomic SePay
-- reconciliation. Both fields remain nullable for manual and legacy Payments.
ALTER TABLE `Payment`
    ADD COLUMN `provider_transaction_id` VARCHAR(191) NULL,
    ADD COLUMN `webhook_received_at` DATETIME(3) NULL;

CREATE UNIQUE INDEX `Payment_provider_transaction_id_key`
    ON `Payment`(`provider_transaction_id`);
