ALTER TABLE `category_meta` ADD COLUMN `currency` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `budget_items` ADD COLUMN `currency` text DEFAULT '' NOT NULL;
