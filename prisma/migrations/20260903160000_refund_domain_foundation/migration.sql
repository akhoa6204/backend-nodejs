-- Phase 7.10C: additive refund audit/linkage foundation. Existing rows remain
-- valid and are not assigned fabricated original Payments, reasons, or actors.
ALTER TABLE `Payment`
    ADD COLUMN `original_payment_id` INTEGER NULL,
    ADD COLUMN `refund_reason` TEXT NULL,
    ADD COLUMN `created_by_user_id` INTEGER NULL;

CREATE INDEX `Payment_original_payment_id_status_idx`
    ON `Payment`(`original_payment_id`, `status`);

CREATE INDEX `Payment_created_by_user_id_idx`
    ON `Payment`(`created_by_user_id`);

ALTER TABLE `Payment`
    ADD CONSTRAINT `Payment_original_payment_id_fkey`
        FOREIGN KEY (`original_payment_id`) REFERENCES `Payment`(`id`)
        ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT `Payment_created_by_user_id_fkey`
        FOREIGN KEY (`created_by_user_id`) REFERENCES `User`(`id`)
        ON DELETE SET NULL ON UPDATE CASCADE;
