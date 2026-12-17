-- CreateTable
CREATE TABLE `GuestRequest` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `booking_id` INTEGER NOT NULL,
    `room_id` INTEGER NULL,
    `type` ENUM('HOUSEKEEPING', 'AMENITY', 'MAINTENANCE', 'FOOD', 'OTHER') NOT NULL,
    `content` VARCHAR(500) NOT NULL,
    `status` ENUM('OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED') NOT NULL DEFAULT 'OPEN',
    `source` ENUM('GUEST', 'STAFF') NOT NULL DEFAULT 'GUEST',
    `note` VARCHAR(255) NULL,
    `created_by_id` INTEGER NULL,
    `handled_by_id` INTEGER NULL,
    `resolved_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `GuestRequest_status_created_at_idx`(`status`, `created_at`),
    INDEX `GuestRequest_booking_id_idx`(`booking_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `GuestRequest` ADD CONSTRAINT `GuestRequest_booking_id_fkey` FOREIGN KEY (`booking_id`) REFERENCES `Booking`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `GuestRequest` ADD CONSTRAINT `GuestRequest_room_id_fkey` FOREIGN KEY (`room_id`) REFERENCES `Room`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `GuestRequest` ADD CONSTRAINT `GuestRequest_handled_by_id_fkey` FOREIGN KEY (`handled_by_id`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

