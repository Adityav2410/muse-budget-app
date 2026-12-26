ALTER TABLE `budget_items` ADD COLUMN `auto_charge` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `budget_items` ADD COLUMN `charge_day` integer;
--> statement-breakpoint
ALTER TABLE `budget_items` ADD COLUMN `charge_month` integer;
