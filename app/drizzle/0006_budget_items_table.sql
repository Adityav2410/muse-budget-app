CREATE TABLE `budget_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`item_id` text NOT NULL,
	`category_id` text DEFAULT '' NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`amount` real DEFAULT 0 NOT NULL,
	`period` text DEFAULT 'monthly' NOT NULL,
	`due_month` integer,
	`first_month` text DEFAULT '' NOT NULL,
	`last_month` text DEFAULT '' NOT NULL
);
