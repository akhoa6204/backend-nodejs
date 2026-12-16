-- CreateTable
CREATE TABLE `RoomRate` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `room_type_id` INTEGER NOT NULL,
    `date` DATE NOT NULL,
    `price` DECIMAL(10, 2) NOT NULL,
    `updated_by_id` INTEGER NULL,
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `RoomRate_date_idx`(`date`),
    UNIQUE INDEX `RoomRate_room_type_id_date_key`(`room_type_id`, `date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PricingRule` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(80) NOT NULL,
    `type` ENUM('WEEKEND', 'SEASON', 'LONG_STAY', 'EARLY_BIRD', 'LAST_MINUTE') NOT NULL,
    `adjustment_percent` DECIMAL(5, 2) NOT NULL,
    `conditions` JSON NOT NULL,
    `channels` JSON NOT NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `RoomRate` ADD CONSTRAINT `RoomRate_room_type_id_fkey` FOREIGN KEY (`room_type_id`) REFERENCES `RoomType`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
