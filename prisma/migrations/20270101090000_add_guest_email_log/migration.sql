-- Automatic guest emails (arrival reminder, cancellation, review invite), sent once per booking
CREATE TABLE `GuestEmailLog` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `booking_id` INTEGER NOT NULL,
  `type` ENUM('ARRIVAL_REMINDER', 'CANCELLATION', 'REVIEW_INVITE') NOT NULL,
  `to` VARCHAR(191) NOT NULL,
  `sent_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE INDEX `GuestEmailLog_booking_id_type_key`(`booking_id`, `type`),
  INDEX `GuestEmailLog_type_sent_at_idx`(`type`, `sent_at`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `GuestEmailLog` ADD CONSTRAINT `GuestEmailLog_booking_id_fkey` FOREIGN KEY (`booking_id`) REFERENCES `Booking`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
