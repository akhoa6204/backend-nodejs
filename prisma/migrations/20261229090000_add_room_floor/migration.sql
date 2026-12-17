-- AlterTable
ALTER TABLE `Room` ADD COLUMN `floor` INTEGER NULL;

-- CreateIndex
CREATE INDEX `Room_floor_idx` ON `Room`(`floor`);

-- Backfill: numeric room names such as 301 or 1205 carry the floor in front.
UPDATE `Room` SET `floor` = FLOOR(CAST(`name` AS UNSIGNED) / 100) WHERE `name` REGEXP '^[0-9]{3,4}$';
