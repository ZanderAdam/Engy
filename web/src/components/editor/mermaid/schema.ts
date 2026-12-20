import { BlockNoteSchema, defaultBlockSpecs } from '@blocknote/core';
import { mermaidBlockSpec } from './block';

export const mermaidSchema = BlockNoteSchema.create({
  blockSpecs: { ...defaultBlockSpecs, mermaid: mermaidBlockSpec() },
});
