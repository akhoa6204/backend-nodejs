-- AlterTable
ALTER TABLE `Invoice` ADD COLUMN `service_charge` DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    ADD COLUMN `tax_rates` JSON NULL;
