CREATE TABLE `ProviderEvent` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `provider` VARCHAR(32) NOT NULL,
    `account_scope` VARCHAR(64) NOT NULL,
    `direction` ENUM('IN', 'OUT') NOT NULL,
    `provider_transaction_id` VARCHAR(191) NOT NULL,
    `payment_id` INTEGER NOT NULL,
    `received_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ProviderEvent_payment_id_key`(`payment_id`),
    UNIQUE INDEX `ProviderEvent_provider_account_direction_transaction_key`(`provider`, `account_scope`, `direction`, `provider_transaction_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Only complete legacy evidence is backfilled. PRIMARY_INBOUND is a stable,
-- non-sensitive compatibility scope; no bank account or secret is persisted.
INSERT INTO `ProviderEvent`
    (`provider`, `account_scope`, `direction`, `provider_transaction_id`, `payment_id`, `received_at`)
SELECT
    'SEPAY', 'PRIMARY_INBOUND', 'IN', `provider_transaction_id`, `id`, `webhook_received_at`
FROM `Payment`
WHERE `provider_transaction_id` IS NOT NULL
  AND `webhook_received_at` IS NOT NULL;

ALTER TABLE `ProviderEvent`
    ADD CONSTRAINT `ProviderEvent_payment_id_fkey`
    FOREIGN KEY (`payment_id`) REFERENCES `Payment`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;
