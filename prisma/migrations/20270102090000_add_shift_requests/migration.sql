-- Staff shift self-registration and swap requests
CREATE TABLE `ShiftRequest` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `type` ENUM('REGISTER', 'SWAP') NOT NULL,
  `status` ENUM('PENDING', 'ACCEPTED', 'APPROVED', 'REJECTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  `requester_id` INTEGER NOT NULL,
  `shift_id` INTEGER NULL,
  `work_date` DATE NULL,
  `assignment_id` INTEGER NULL,
  `target_staff_id` INTEGER NULL,
  `target_assignment_id` INTEGER NULL,
  `note` VARCHAR(255) NULL,
  `review_note` VARCHAR(255) NULL,
  `reviewed_by_id` INTEGER NULL,
  `reviewed_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  INDEX `ShiftRequest_status_idx`(`status`),
  INDEX `ShiftRequest_requester_id_idx`(`requester_id`),
  INDEX `ShiftRequest_target_staff_id_idx`(`target_staff_id`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `ShiftRequest` ADD CONSTRAINT `ShiftRequest_requester_id_fkey` FOREIGN KEY (`requester_id`) REFERENCES `Staff`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ShiftRequest` ADD CONSTRAINT `ShiftRequest_target_staff_id_fkey` FOREIGN KEY (`target_staff_id`) REFERENCES `Staff`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
