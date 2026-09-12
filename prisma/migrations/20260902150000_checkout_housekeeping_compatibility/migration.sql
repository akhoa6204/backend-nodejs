-- Java permits separate Booking-linked housekeeping tasks for the same room,
-- date, and type. Lifecycle locking and the Booking transition prevent a
-- duplicate checkout task for one Booking.
DROP INDEX `HousekeepingTask_room_id_work_date_type_key` ON `HousekeepingTask`;
CREATE INDEX `HousekeepingTask_room_id_work_date_type_idx`
    ON `HousekeepingTask`(`room_id`, `work_date`, `type`);
