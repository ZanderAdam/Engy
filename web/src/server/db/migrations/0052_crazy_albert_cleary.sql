CREATE TABLE `game_feedback` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`report_id` text NOT NULL,
	`text` text NOT NULL,
	`game_info` text NOT NULL,
	`folder_path` text NOT NULL,
	`state` text DEFAULT 'queued' NOT NULL,
	`first_delivery` text DEFAULT 'queued' NOT NULL,
	`session_id` text,
	`task_id` integer,
	`created_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `game_feedback_project_report_unique` ON `game_feedback` (`project_id`,`report_id`);--> statement-breakpoint
CREATE INDEX `idx_game_feedback_state_session` ON `game_feedback` (`state`,`session_id`);--> statement-breakpoint
CREATE TABLE `game_tokens` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` text NOT NULL,
	`last_used_at` text,
	`revoked_at` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `game_tokens_token_hash_unique` ON `game_tokens` (`token_hash`);--> statement-breakpoint
CREATE INDEX `idx_game_tokens_project` ON `game_tokens` (`project_id`);--> statement-breakpoint
CREATE TABLE `mod_trust` (
	`mod_id` text PRIMARY KEY NOT NULL,
	`command_hash` text NOT NULL,
	`trusted_at` text NOT NULL
);
