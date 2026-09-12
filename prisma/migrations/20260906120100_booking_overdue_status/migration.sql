-- Phase 18.3: add the operational paid/unresolved Booking status without
-- rewriting existing data. MySQL may rebuild and lock Booking while changing
-- the enum and adding the supporting scheduler index.
ALTER TABLE `Booking`
    MODIFY `status` ENUM('PENDING', 'CONFIRMED', 'CANCELLED', 'CHECKED_IN', 'CHECKED_OUT', 'NO_SHOW', 'OVERDUE') NOT NULL DEFAULT 'PENDING';

CREATE INDEX `Booking_status_check_out_idx` ON `Booking`(`status`, `check_out`);
