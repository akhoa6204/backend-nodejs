-- AlterTable
ALTER TABLE `User` ADD COLUMN `dob` DATE NULL;

-- CreateTable
CREATE TABLE `InvalidatedToken` (
    `id` VARCHAR(191) NOT NULL,
    `expiry_time` DATETIME(3) NOT NULL,

    INDEX `InvalidatedToken_expiry_time_idx`(`expiry_time`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
