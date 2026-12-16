-- CreateTable
CREATE TABLE `MaintenanceTicket` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `room_id` INTEGER NULL,
    `location` VARCHAR(120) NULL,
    `category` VARCHAR(60) NOT NULL,
    `description` TEXT NOT NULL,
    `priority` ENUM('LOW', 'MEDIUM', 'HIGH') NOT NULL DEFAULT 'MEDIUM',
    `status` ENUM('OPEN', 'IN_PROGRESS', 'WAITING_PARTS', 'DONE', 'CANCELLED') NOT NULL DEFAULT 'OPEN',
    `vendor` VARCHAR(120) NULL,
    `note` VARCHAR(255) NULL,
    `blocks_room` BOOLEAN NOT NULL DEFAULT false,
    `expected_done_at` DATETIME(3) NULL,
    `resolved_at` DATETIME(3) NULL,
    `reported_by_id` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `MaintenanceTicket_status_created_at_idx`(`status`, `created_at`),
    INDEX `MaintenanceTicket_room_id_status_idx`(`room_id`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `MaintenanceTicket` ADD CONSTRAINT `MaintenanceTicket_room_id_fkey` FOREIGN KEY (`room_id`) REFERENCES `Room`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
