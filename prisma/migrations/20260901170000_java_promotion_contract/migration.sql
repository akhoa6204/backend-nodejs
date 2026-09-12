-- Phase 5: align the fresh Node database with the Java Promotion domain.
DROP TABLE IF EXISTS `_PromotionRoomTypes`;
DROP TABLE IF EXISTS `PromotionRoomType`;

ALTER TABLE `Promotion`
    DROP INDEX `Promotion_code_key`,
    DROP COLUMN `eligible_for`,
    MODIFY `description` TEXT NOT NULL,
    MODIFY `type` ENUM('PERCENTAGE', 'FIXED_AMOUNT') NOT NULL,
    MODIFY `start_at` DATE NOT NULL,
    MODIFY `end_at` DATE NOT NULL,
    MODIFY `scope` ENUM('ROOM', 'SERVICE', 'INVOICE') NOT NULL,
    MODIFY `quota_total` INTEGER NOT NULL;

CREATE INDEX `Promotion_code_idx` ON `Promotion`(`code`);
