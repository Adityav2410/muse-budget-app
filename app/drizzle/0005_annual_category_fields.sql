ALTER TABLE `category_meta` ADD COLUMN `yearly_amount` real;
--> statement-breakpoint
ALTER TABLE `category_meta` ADD COLUMN `annual_type` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `category_meta` ADD COLUMN `due_month` integer;
