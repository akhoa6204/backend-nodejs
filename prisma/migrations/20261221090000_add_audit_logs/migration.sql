-- CreateTable
CREATE TABLE `AuditLog` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `actor_id` INTEGER NULL,
    `actor_name` VARCHAR(120) NULL,
    `actor_role` VARCHAR(20) NULL,
    `action` VARCHAR(48) NOT NULL,
    `category` VARCHAR(16) NOT NULL,
    `entity_type` VARCHAR(24) NOT NULL,
    `entity_id` VARCHAR(64) NULL,
    `method` VARCHAR(8) NOT NULL,
    `path` VARCHAR(255) NOT NULL,
    `details` JSON NULL,
    `ip` VARCHAR(64) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AuditLog_created_at_idx`(`created_at`),
    INDEX `AuditLog_category_created_at_idx`(`category`, `created_at`),
    INDEX `AuditLog_actor_id_created_at_idx`(`actor_id`, `created_at`),
    INDEX `AuditLog_entity_type_entity_id_idx`(`entity_type`, `entity_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
