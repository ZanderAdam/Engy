import type { RouterOutputs } from '@/lib/trpc';

export type ModList = RouterOutputs['mod']['list'];
export type ModInfo = ModList['mods'][number];
export type ModError = ModList['errors'][number];
