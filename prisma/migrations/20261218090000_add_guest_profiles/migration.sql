-- CreateTable
CREATE TABLE `GuestProfile` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `full_name` VARCHAR(120) NOT NULL,
    `phone` VARCHAR(30) NULL,
    `phone_key` VARCHAR(20) NULL,
    `email` VARCHAR(191) NULL,
    `id_type` ENUM('CCCD', 'PASSPORT') NULL,
    `id_number` VARCHAR(30) NULL,
    `dob` DATE NULL,
    `nationality` VARCHAR(60) NULL,
    `address` VARCHAR(255) NULL,
    `tags` JSON NOT NULL,
    `note` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `GuestProfile_phone_key_key`(`phone_key`),
    INDEX `GuestProfile_email_idx`(`email`),
    INDEX `GuestProfile_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
