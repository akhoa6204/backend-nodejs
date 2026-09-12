-- ProviderEvent is the sole persisted provider identity and receipt-time model.
DROP INDEX `Payment_provider_transaction_id_key` ON `Payment`;

ALTER TABLE `Payment`
    DROP COLUMN `provider_transaction_id`,
    DROP COLUMN `webhook_received_at`;
