-- CreateTable
CREATE TABLE `InspectionItem` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `task_id` INTEGER NOT NULL,
    `category` ENUM('MINIBAR', 'EQUIPMENT', 'LINEN', 'BATHROOM', 'LOST_FOUND') NOT NULL,
    `label` VARCHAR(120) NOT NULL,
    `status` ENUM('OK', 'USED', 'MISSING', 'DAMAGED', 'FOUND') NOT NULL DEFAULT 'OK',
    `quantity` INTEGER NOT NULL DEFAULT 0,
    `service_id` INTEGER NULL,
    `note` TEXT NULL,
    `waived` BOOLEAN NOT NULL DEFAULT false,
    `waived_by_id` INTEGER NULL,
    `invoice_item_id` INTEGER NULL,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `InspectionItem_invoice_item_id_key`(`invoice_item_id`),
    INDEX `InspectionItem_task_id_idx`(`task_id`),
    INDEX `InspectionItem_service_id_idx`(`service_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `InspectionPhoto` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `item_id` INTEGER NOT NULL,
    `url` VARCHAR(500) NOT NULL,
    `public_id` VARCHAR(255) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `InspectionPhoto_item_id_idx`(`item_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `InspectionItem` ADD CONSTRAINT `InspectionItem_task_id_fkey` FOREIGN KEY (`task_id`) REFERENCES `HousekeepingTask`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `InspectionItem` ADD CONSTRAINT `InspectionItem_service_id_fkey` FOREIGN KEY (`service_id`) REFERENCES `Service`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `InspectionPhoto` ADD CONSTRAINT `InspectionPhoto_item_id_fkey` FOREIGN KEY (`item_id`) REFERENCES `InspectionItem`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
