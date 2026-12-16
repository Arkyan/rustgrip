-- rustgrip_cmp_a → rustgrip_cmp_b

-- Drop views that change or go away
DROP VIEW `rustgrip_cmp_b`.`big_orders`;
-- DESTRUCTIVE
DROP VIEW `rustgrip_cmp_b`.`stale`;

-- Drop foreign keys that change or go away
ALTER TABLE `rustgrip_cmp_b`.`orders` DROP FOREIGN KEY `orders_customer_fk`;

-- Drop constraints and indexes that change or go away
DROP INDEX `orders_qty` ON `rustgrip_cmp_b`.`orders`;

-- Drop tables
-- DESTRUCTIVE
DROP TABLE `rustgrip_cmp_b`.`old_stuff`;

-- Create tables
CREATE TABLE `rustgrip_cmp_b`.`audit` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `at` datetime NULL,
  `what` text NULL,
  PRIMARY KEY (`id`)
);

-- Columns
ALTER TABLE `rustgrip_cmp_b`.`customer` MODIFY COLUMN `email` varchar(200) NOT NULL;
ALTER TABLE `rustgrip_cmp_b`.`customer` MODIFY COLUMN `name` varchar(80) NULL DEFAULT 'anon';
ALTER TABLE `rustgrip_cmp_b`.`customer` MODIFY COLUMN `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP;
-- DESTRUCTIVE
ALTER TABLE `rustgrip_cmp_b`.`customer` DROP COLUMN `legacy_code`;
ALTER TABLE `rustgrip_cmp_b`.`orders` MODIFY COLUMN `customer_id` bigint NOT NULL;
ALTER TABLE `rustgrip_cmp_b`.`orders` MODIFY COLUMN `qty` int NOT NULL DEFAULT 1;
-- DESTRUCTIVE
ALTER TABLE `rustgrip_cmp_b`.`orders` MODIFY COLUMN `note` varchar(50) NULL;
ALTER TABLE `rustgrip_cmp_b`.`orders` ADD COLUMN `product_id` int NULL;
ALTER TABLE `rustgrip_cmp_b`.`product` MODIFY COLUMN `sku` varchar(40) NOT NULL;

-- Add primary keys, constraints and indexes
CREATE UNIQUE INDEX `customer_email_key` ON `rustgrip_cmp_b`.`customer` (`email`);
CREATE INDEX `orders_product_fk` ON `rustgrip_cmp_b`.`orders` (`product_id`);
CREATE INDEX `orders_qty` ON `rustgrip_cmp_b`.`orders` (`qty`, `note`);
CREATE INDEX `product_sku` ON `rustgrip_cmp_b`.`product` (`sku`);
ALTER TABLE `rustgrip_cmp_b`.`product` ADD CONSTRAINT `product_price_check` CHECK ((`price` >= 0));

-- Add foreign keys
ALTER TABLE `rustgrip_cmp_b`.`orders` ADD CONSTRAINT `orders_customer_fk` FOREIGN KEY (`customer_id`) REFERENCES `rustgrip_cmp_b`.`customer` (`id`) ON DELETE CASCADE;
ALTER TABLE `rustgrip_cmp_b`.`orders` ADD CONSTRAINT `orders_product_fk` FOREIGN KEY (`product_id`) REFERENCES `rustgrip_cmp_b`.`product` (`id`);

-- Create views
CREATE VIEW `rustgrip_cmp_b`.`big_orders` AS
select `rustgrip_cmp_b`.`orders`.`id` AS `id`,`rustgrip_cmp_b`.`orders`.`qty` AS `qty` from `rustgrip_cmp_b`.`orders` where (`rustgrip_cmp_b`.`orders`.`qty` > 10);
CREATE VIEW `rustgrip_cmp_b`.`huge_orders` AS
select `rustgrip_cmp_b`.`big_orders`.`id` AS `id` from `rustgrip_cmp_b`.`big_orders` where (`rustgrip_cmp_b`.`big_orders`.`qty` > 100);
