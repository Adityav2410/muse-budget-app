ALTER TABLE `rules` ADD COLUMN `conditions_json` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `rules` ADD COLUMN `actions_json` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `rules` ADD COLUMN `sentence` text DEFAULT '' NOT NULL;
