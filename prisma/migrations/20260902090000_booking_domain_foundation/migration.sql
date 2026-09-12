-- Phase 6.1: Booking domain and Prisma foundation.

-- Booking lifecycle fields and scheduler support.
ALTER TABLE `Booking`
    ADD COLUMN `booking_code` VARCHAR(191) NOT NULL,
    ADD COLUMN `email_locale` ENUM('VI', 'EN') NOT NULL DEFAULT 'VI',
    ADD COLUMN `refundable` BOOLEAN NOT NULL DEFAULT false,
    MODIFY `status` ENUM('PENDING', 'CONFIRMED', 'CANCELLED', 'CHECKED_IN', 'CHECKED_OUT', 'NO_SHOW') NOT NULL DEFAULT 'PENDING';

CREATE UNIQUE INDEX `Booking_booking_code_key` ON `Booking`(`booking_code`);
CREATE INDEX `Booking_status_created_at_idx` ON `Booking`(`status`, `created_at`);

-- Cancellation attribution. The User row is restricted from deletion so the
-- historical cancelling actor cannot be erased accidentally.
ALTER TABLE `CancelReason`
    ADD COLUMN `staff_cancel` BOOLEAN NOT NULL DEFAULT false,
    MODIFY `user_id` INTEGER NOT NULL;

ALTER TABLE `CancelReason`
    ADD CONSTRAINT `CancelReason_user_id_fkey`
    FOREIGN KEY (`user_id`) REFERENCES `User`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- Minimal Invoice lifecycle required by Booking. Existing discount/tax/
-- paid_amount columns remain transitional until the full Invoice migration.
ALTER TABLE `Invoice`
    ADD COLUMN `invoice_code` VARCHAR(191) NOT NULL,
    ADD COLUMN `discount_amount` DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    ADD COLUMN `remaining_amount` DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    ADD COLUMN `issued_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN `paid_at` DATETIME(3) NULL,
    MODIFY `status` ENUM('PENDING', 'ACTIVE', 'DONE', 'CANCELLED') NOT NULL DEFAULT 'PENDING';

CREATE UNIQUE INDEX `Invoice_invoice_code_key` ON `Invoice`(`invoice_code`);

-- Java-compatible item types needed for later complete Invoice aggregation.
ALTER TABLE `InvoiceItem`
    MODIFY `type` ENUM('ROOM', 'SERVICE', 'FEE', 'TAX') NOT NULL;

-- Java-compatible Payment semantics needed by later Booking lifecycle gates.
ALTER TABLE `Payment`
    MODIFY `type` ENUM('DEPOSIT', 'ROOM_PAYMENT', 'SERVICE_PAYMENT', 'REFUND') NOT NULL DEFAULT 'ROOM_PAYMENT',
    MODIFY `status` ENUM('PENDING', 'SUCCESS', 'FAILED') NOT NULL DEFAULT 'PENDING';

-- Historical promotion snapshots. promotion_id intentionally has no foreign
-- key to Promotion: later Promotion edits/deletion must not affect history.
CREATE TABLE `InvoicePromotion` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `invoice_id` INTEGER NOT NULL,
    `promotion_id` INTEGER NOT NULL,
    `promotion_code` VARCHAR(191) NULL,
    `promotion_name` VARCHAR(191) NOT NULL,
    `discount_type` ENUM('PERCENTAGE', 'FIXED_AMOUNT') NOT NULL,
    `discount_value` DECIMAL(10, 2) NOT NULL,
    `discount_amount` DECIMAL(10, 2) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `InvoicePromotion_invoice_id_idx`(`invoice_id`),
    INDEX `InvoicePromotion_promotion_id_idx`(`promotion_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `InvoicePromotion`
    ADD CONSTRAINT `InvoicePromotion_invoice_id_fkey`
    FOREIGN KEY (`invoice_id`) REFERENCES `Invoice`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE;
