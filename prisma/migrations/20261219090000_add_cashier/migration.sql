-- CreateTable
CREATE TABLE `EInvoice` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `invoice_id` INTEGER NOT NULL,
    `number` VARCHAR(16) NOT NULL,
    `series` VARCHAR(16) NOT NULL,
    `buyer_type` ENUM('PERSONAL', 'COMPANY') NOT NULL,
    `buyer_name` VARCHAR(160) NOT NULL,
    `tax_code` VARCHAR(20) NULL,
    `address` VARCHAR(255) NULL,
    `email` VARCHAR(191) NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `issued_by_id` INTEGER NULL,
    `issued_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `EInvoice_invoice_id_key`(`invoice_id`),
    UNIQUE INDEX `EInvoice_number_key`(`number`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CashierShiftClose` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `business_date` DATE NOT NULL,
    `opening_cash` DECIMAL(12, 2) NOT NULL,
    `cash_in` DECIMAL(12, 2) NOT NULL,
    `cash_out` DECIMAL(12, 2) NOT NULL,
    `expected_cash` DECIMAL(12, 2) NOT NULL,
    `counted_cash` DECIMAL(12, 2) NOT NULL,
    `difference` DECIMAL(12, 2) NOT NULL,
    `note` VARCHAR(255) NULL,
    `closed_by_id` INTEGER NULL,
    `closed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `CashierShiftClose_business_date_idx`(`business_date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `EInvoice` ADD CONSTRAINT `EInvoice_invoice_id_fkey` FOREIGN KEY (`invoice_id`) REFERENCES `Invoice`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
