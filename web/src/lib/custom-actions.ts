export const CUSTOM_ACTION_ICONS = ['play', 'build', 'test', 'debug', 'terminal', 'deploy'] as const;

export type CustomActionIcon = (typeof CUSTOM_ACTION_ICONS)[number];
