-- CreateTable
CREATE TABLE `Attendance` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `assignment_id` INTEGER NOT NULL,
    `staff_id` INTEGER NOT NULL,
    `check_in_at` DATETIME(3) NULL,
    `check_out_at` DATETIME(3) NULL,
    `note` VARCHAR(255) NULL,
    `edited_by_id` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Attendance_assignment_id_key`(`assignment_id`),
    INDEX `Attendance_staff_id_check_in_at_idx`(`staff_id`, `check_in_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Attendance` ADD CONSTRAINT `Attendance_assignment_id_fkey` FOREIGN KEY (`assignment_id`) REFERENCES `StaffShiftAssignment`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
