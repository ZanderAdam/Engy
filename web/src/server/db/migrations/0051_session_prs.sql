CREATE TABLE `session_prs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_key` text NOT NULL,
	`repo_full_name` text NOT NULL,
	`number` integer NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_prs_session_pr_unique` ON `session_prs` (`session_key`,`repo_full_name`,`number`);