-- AlterTable
ALTER TABLE `Promotion` MODIFY `type` ENUM('PERCENTAGE', 'FIXED_AMOUNT', 'FREE_NIGHTS', 'FIXED_PRICE', 'FREE_SERVICE') NOT NULL,
    ADD COLUMN `room_type_ids` JSON NULL,
    ADD COLUMN `min_nights` INTEGER NULL,
    ADD COLUMN `min_advance_days` INTEGER NULL,
    ADD COLUMN `max_advance_days` INTEGER NULL,
    ADD COLUMN `gift_service_id` INTEGER NULL;

-- AlterTable: invoice snapshots share the enum.
ALTER TABLE `InvoicePromotion` MODIFY `discount_type` ENUM('PERCENTAGE', 'FIXED_AMOUNT', 'FREE_NIGHTS', 'FIXED_PRICE', 'FREE_SERVICE') NOT NULL;
