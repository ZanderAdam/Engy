import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { eq } from 'drizzle-orm';
import { applyMarkEdit, mediaMarkSchema } from '@/lib/media';
import { getDb } from '../../db/client';
import { mediaMarks } from '../../db/schema';
import { listMedia } from '../../media/list';
import { startsWithPrefix } from '../../lib/path-prefix';
import { resolveMediaDir } from '../../media/paths';
import { broadcastMediaMarksChange } from '../../ws/broadcast';
import { router, publicProcedure } from '../trpc';

const MAX_MARKS = 500;

const documentPathSchema = z.string().startsWith('media://');

function toListError(err: unknown, dir: string): unknown {
  const message = err instanceof Error ? err.message : String(err);
  if (/ENOENT|ENOTDIR/.test(message)) {
    return new TRPCError({ code: 'NOT_FOUND', message: `Directory not found: ${dir}` });
  }
  if (message.includes('No daemon connected')) {
    return new TRPCError({ code: 'PRECONDITION_FAILED', message: 'No daemon connected' });
  }
  if (/outside allowed workspace roots|A mod cannot use/.test(message)) {
    return new TRPCError({ code: 'FORBIDDEN', message: `Engy does not list this folder: ${dir}` });
  }
  return err;
}

export const mediaRouter = router({
  list: publicProcedure
    .input(z.object({ dir: z.string().min(1), recursive: z.boolean().default(true) }))
    .query(async ({ input, ctx }) => {
      const dir = resolveMediaDir(input.dir);
      try {
        return await listMedia(ctx.state, dir, input.recursive);
      } catch (err) {
        throw toListError(err, input.dir);
      }
    }),

  marks: publicProcedure
    .input(z.object({ documentPath: documentPathSchema, prefix: z.boolean().optional() }))
    .query(({ input }) =>
      getDb()
        .select({ documentPath: mediaMarks.documentPath, marks: mediaMarks.marks })
        .from(mediaMarks)
        .where(
          input.prefix
            ? startsWithPrefix(mediaMarks.documentPath, input.documentPath)
            : eq(mediaMarks.documentPath, input.documentPath),
        )
        .all(),
    ),

  // Edits, not the whole list: two devices can draw on one file at the same time.
  editMarks: publicProcedure
    .input(
      z.object({
        documentPath: documentPathSchema,
        add: z.array(mediaMarkSchema).max(MAX_MARKS).default([]),
        remove: z.array(z.string()).max(MAX_MARKS).default([]),
      }),
    )
    .mutation(({ input: { documentPath, add, remove } }) => {
      const marks = getDb().transaction((tx) => {
        const stored = tx
          .select()
          .from(mediaMarks)
          .where(eq(mediaMarks.documentPath, documentPath))
          .get();
        const next = applyMarkEdit(stored?.marks ?? [], { add, remove });
        if (next.length > MAX_MARKS) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `A file can have at most ${MAX_MARKS} drawings. Remove some first.`,
          });
        }
        if (next.length === 0) {
          tx.delete(mediaMarks).where(eq(mediaMarks.documentPath, documentPath)).run();
          return next;
        }
        const values = { marks: next, updatedAt: new Date().toISOString() };
        tx.insert(mediaMarks)
          .values({ documentPath, ...values })
          .onConflictDoUpdate({ target: mediaMarks.documentPath, set: values })
          .run();
        return next;
      });
      broadcastMediaMarksChange(documentPath);
      return { marks };
    }),
});
