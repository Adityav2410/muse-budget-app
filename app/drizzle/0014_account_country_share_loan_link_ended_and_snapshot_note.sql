ALTER TABLE `accounts` ADD COLUMN `country` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `accounts` ADD COLUMN `share_pct` real;
--> statement-breakpoint
ALTER TABLE `accounts` ADD COLUMN `loan_link_id` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `accounts` ADD COLUMN `ended_on` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `accounts` ADD COLUMN `paid_amount` real;
--> statement-breakpoint
ALTER TABLE `accounts` ADD COLUMN `paid_date` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `balance_snapshots` ADD COLUMN `note` text DEFAULT '' NOT NULL;
