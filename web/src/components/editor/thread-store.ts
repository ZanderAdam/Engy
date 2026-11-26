import {
  ThreadStore,
  ThreadStoreAuth,
  DefaultThreadStoreAuth,
  type ThreadData,
  type CommentData,
  type CommentBody,
} from '@blocknote/core/comments';
import { createTRPCClient } from '@trpc/client';
import { toast } from 'sonner';
import type { AppRouter } from '@/server/trpc/root';
import { randomId } from '@/lib/random-id';
import { getTrpcClientOptions } from '@/lib/trpc';
import type { ThreadAnchor } from './comments/types';

export { DefaultThreadStoreAuth };

/** Minimal interface required by DocumentEditor and snapshot/reconcile utilities. */
export interface CommentStore extends ThreadStore {
  /** Resolves when the store has finished its initial load (DB-backed stores only). */
  readonly ready?: Promise<void>;
  /** Document this store is bound to (DB-backed stores only). */
  readonly documentPath?: string;
  /** Workspace the document's threads belong to (DB-backed stores only). */
  readonly workspaceSlug?: string;
  getThreads(): Map<string, ThreadData>;
  subscribe(cb: (threads: Map<string, ThreadData>) => void): () => void;
  setThreadMetadata(threadId: string, anchor: Record<string, unknown>): void;
  /** Re-reads threads from the DB, discarding local state (DB-backed stores only). */
  refresh?(): Promise<void>;
  /** The editor's anchor for the text a new thread is about to mark; null when no editor is attached. */
  anchorSource: AnchorSource | null;
}

export type AnchorSource = () => ThreadAnchor | null;

const USER_ID = 'local-user';

// BlockNote marks the selection only after createThread returns, so the anchor
// must be read from the editor now or the first send goes out without it.
function newThreadMetadata(metadata: unknown, anchorSource: AnchorSource | null): unknown {
  const anchor = anchorSource?.();
  if (!anchor) return metadata;
  return { ...(metadata as Record<string, unknown> | undefined), anchor };
}

// ---------------------------------------------------------------------------
// InMemoryThreadStore — session-scoped, no persistence
// ---------------------------------------------------------------------------

export class InMemoryThreadStore extends ThreadStore implements CommentStore {
  private threads: Map<string, ThreadData> = new Map();
  private subscribers: Set<(threads: Map<string, ThreadData>) => void> = new Set();
  private readonly userId: string;
  anchorSource: AnchorSource | null = null;

  constructor(userId: string, auth: ThreadStoreAuth) {
    super(auth);
    this.userId = userId;
  }

  private generateId(): string {
    return `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
  }

  private notify(): void {
    this.subscribers.forEach((cb) => cb(new Map(this.threads)));
  }

  addThreadToDocument = undefined;

  async createThread(options: {
    initialComment: { body: CommentBody; metadata?: unknown };
    metadata?: unknown;
  }): Promise<ThreadData> {
    const threadId = this.generateId();
    const commentId = this.generateId();

    const comment: CommentData = {
      type: 'comment',
      id: commentId,
      userId: this.userId,
      createdAt: new Date(),
      updatedAt: new Date(),
      reactions: [],
      body: options.initialComment.body,
      metadata: options.initialComment.metadata,
    };

    const thread: ThreadData = {
      type: 'thread',
      id: threadId,
      createdAt: new Date(),
      updatedAt: new Date(),
      comments: [comment],
      resolved: false,
      metadata: newThreadMetadata(options.metadata, this.anchorSource),
    };

    this.threads.set(threadId, thread);
    this.notify();
    return thread;
  }

  async addComment(options: {
    comment: { body: CommentBody; metadata?: unknown };
    threadId: string;
  }): Promise<CommentData> {
    const thread = this.threads.get(options.threadId);
    if (!thread) throw new Error(`Thread ${options.threadId} not found`);

    const comment: CommentData = {
      type: 'comment',
      id: this.generateId(),
      userId: this.userId,
      createdAt: new Date(),
      updatedAt: new Date(),
      reactions: [],
      body: options.comment.body,
      metadata: options.comment.metadata,
    };

    thread.comments.push(comment);
    thread.updatedAt = new Date();
    this.notify();
    return comment;
  }

  async updateComment(options: {
    comment: { body: CommentBody; metadata?: unknown };
    threadId: string;
    commentId: string;
  }): Promise<void> {
    const thread = this.threads.get(options.threadId);
    if (!thread) throw new Error(`Thread ${options.threadId} not found`);
    const comment = thread.comments.find((c) => c.id === options.commentId);
    if (!comment) throw new Error(`Comment ${options.commentId} not found`);

    comment.body = options.comment.body;
    comment.metadata = options.comment.metadata;
    comment.updatedAt = new Date();
    thread.updatedAt = new Date();
    this.notify();
  }

  async deleteComment(options: { threadId: string; commentId: string }): Promise<void> {
    const thread = this.threads.get(options.threadId);
    if (!thread) throw new Error(`Thread ${options.threadId} not found`);
    const remaining = thread.comments.filter((c) => c.id !== options.commentId);
    if (remaining.length > 0) {
      this.threads.set(options.threadId, { ...thread, comments: remaining, updatedAt: new Date() });
      this.notify();
    } else {
      await this.deleteThread({ threadId: options.threadId });
    }
  }

  async deleteThread(options: { threadId: string }): Promise<void> {
    this.threads.delete(options.threadId);
    this.notify();
  }

  async resolveThread(options: { threadId: string }): Promise<void> {
    const thread = this.threads.get(options.threadId);
    if (!thread) throw new Error(`Thread ${options.threadId} not found`);
    thread.resolved = true;
    thread.resolvedBy = this.userId;
    thread.resolvedUpdatedAt = new Date();
    thread.updatedAt = new Date();
    this.notify();
  }

  async unresolveThread(options: { threadId: string }): Promise<void> {
    const thread = this.threads.get(options.threadId);
    if (!thread) throw new Error(`Thread ${options.threadId} not found`);
    thread.resolved = false;
    thread.resolvedBy = undefined;
    thread.resolvedUpdatedAt = undefined;
    thread.updatedAt = new Date();
    this.notify();
  }

  async addReaction(): Promise<void> {}
  async deleteReaction(): Promise<void> {}

  getThread(threadId: string): ThreadData {
    const thread = this.threads.get(threadId);
    if (!thread) throw new Error(`Thread ${threadId} not found`);
    return thread;
  }

  getThreads(): Map<string, ThreadData> {
    return new Map(this.threads);
  }

  subscribe(cb: (threads: Map<string, ThreadData>) => void): () => void {
    this.subscribers.add(cb);
    return () => { this.subscribers.delete(cb); };
  }

  setThreadMetadata(threadId: string, anchor: Record<string, unknown>): void {
    const thread = this.threads.get(threadId);
    if (!thread) return;
    thread.metadata = { ...(thread.metadata as Record<string, unknown> | undefined), ...anchor };
  }
}

// ---------------------------------------------------------------------------
// EngyThreadStore — DB-backed, persists across page reloads
// ---------------------------------------------------------------------------

type Reaction = { emoji: string; createdAt: string; userIds: string[] };

function toCommentData(db: Record<string, unknown>): CommentData {
  const base = {
    type: 'comment' as const,
    id: db.id as string,
    userId: db.userId as string,
    createdAt: new Date(db.createdAt as string),
    updatedAt: new Date(db.updatedAt as string),
    reactions: ((db.reactions as Reaction[]) ?? []).map(
      (r) => ({ emoji: r.emoji, createdAt: new Date(r.createdAt), userIds: r.userIds }),
    ),
    metadata: db.metadata ?? {},
  };
  if (db.deletedAt) {
    return { ...base, deletedAt: new Date(db.deletedAt as string), body: undefined } as CommentData;
  }
  return { ...base, body: db.body } as CommentData;
}

function toThreadData(db: Record<string, unknown>): ThreadData {
  const comments = (db.comments as Array<Record<string, unknown>>) ?? [];
  return {
    type: 'thread' as const,
    id: db.id as string,
    createdAt: new Date(db.createdAt as string),
    updatedAt: new Date(db.updatedAt as string),
    resolved: db.resolved as boolean,
    resolvedUpdatedAt: db.resolvedAt ? new Date(db.resolvedAt as string) : undefined,
    resolvedBy: (db.resolvedBy as string) ?? undefined,
    metadata: db.metadata ?? {},
    comments: comments.map(toCommentData),
  };
}

type TrpcClient = ReturnType<typeof createTRPCClient<AppRouter>>;

// The tRPC client is a callable proxy. Keeping it as an instance field makes it
// reachable by React's dev render-logging, which deep-walks component props and
// invokes the proxy — throwing "client[procedureType] is not a function". Holding
// it in a side WeakMap keeps it off the instance's own properties entirely.
const trpcClients = new WeakMap<EngyThreadStore, TrpcClient>();

export class EngyThreadStore extends ThreadStore implements CommentStore {
  private threads: Map<string, ThreadData> = new Map();
  private subscribers: Set<(threads: Map<string, ThreadData>) => void> = new Set();
  readonly workspaceSlug: string | undefined;
  readonly documentPath: string;
  anchorSource: AnchorSource | null = null;

  readonly ready: Promise<void>;

  constructor(workspaceSlug: string | undefined, documentPath: string) {
    super(new DefaultThreadStoreAuth(USER_ID, 'editor'));
    this.workspaceSlug = workspaceSlug;
    this.documentPath = documentPath;
    trpcClients.set(
      this,
      createTRPCClient<AppRouter>({
        ...getTrpcClientOptions(),
      }),
    );
    this.ready = this.loadFromDb();
  }

  private get client(): TrpcClient {
    const client = trpcClients.get(this);
    if (!client) {
      throw new Error('EngyThreadStore: tRPC client accessed before construction completed');
    }
    return client;
  }

  async refresh(): Promise<void> {
    return this.loadFromDb();
  }

  private async loadFromDb(): Promise<void> {
    const dbThreads = await this.client.comment.listThreads.query({
      workspaceSlug: this.workspaceSlug,
      documentPath: this.documentPath,
    });
    this.threads = new Map(
      (dbThreads as Array<Record<string, unknown>>).map((t) => {
        const td = toThreadData(t);
        return [td.id, td];
      }),
    );
    this.notify();
  }

  private notify(): void {
    this.subscribers.forEach((cb) => cb(new Map(this.threads)));
  }

  private patchThread(threadId: string, patch: (thread: ThreadData) => Partial<ThreadData>): void {
    const thread = this.threads.get(threadId);
    if (!thread) return;
    this.threads.set(threadId, { ...thread, ...patch(thread) });
    this.notify();
  }

  addThreadToDocument = undefined;

  async createThread(options: {
    initialComment: { body: CommentBody; metadata?: unknown };
    metadata?: unknown;
  }): Promise<ThreadData> {
    const threadId = randomId();
    const commentId = randomId();
    const now = new Date();
    const metadata = newThreadMetadata(options.metadata, this.anchorSource);

    const thread: ThreadData = {
      type: 'thread',
      id: threadId,
      createdAt: now,
      updatedAt: now,
      resolved: false,
      metadata: metadata ?? {},
      comments: [{
        type: 'comment',
        id: commentId,
        userId: USER_ID,
        createdAt: now,
        updatedAt: now,
        body: options.initialComment.body,
        reactions: [],
        metadata: options.initialComment.metadata ?? {},
      }],
    };

    this.threads.set(threadId, thread);
    this.notify();

    this.client.comment.createThread
      .mutate({
        workspaceSlug: this.workspaceSlug,
        documentPath: this.documentPath,
        threadId,
        initialComment: { id: commentId, body: options.initialComment.body, metadata: options.initialComment.metadata },
        metadata,
      })
      .catch((err: unknown) => {
        this.threads.delete(threadId);
        this.notify();
        toast.error('Failed to save comment', { description: err instanceof Error ? err.message : undefined });
      });

    return thread;
  }

  async addComment(options: {
    comment: { body: CommentBody; metadata?: unknown };
    threadId: string;
  }): Promise<CommentData> {
    const commentId = randomId();
    const now = new Date();
    const commentData: CommentData = {
      type: 'comment',
      id: commentId,
      userId: USER_ID,
      createdAt: now,
      updatedAt: now,
      body: options.comment.body,
      reactions: [],
      metadata: options.comment.metadata ?? {},
    };

    this.patchThread(options.threadId, (thread) => ({
      comments: [...thread.comments, commentData],
      updatedAt: now,
    }));

    this.client.comment.addComment
      .mutate({
        workspaceSlug: this.workspaceSlug,
        threadId: options.threadId,
        commentId,
        body: options.comment.body,
        metadata: options.comment.metadata,
      })
      .catch((err: unknown) => {
        this.patchThread(options.threadId, (t) => ({
          comments: t.comments.filter((c) => c.id !== commentId),
        }));
        toast.error('Failed to save comment', { description: err instanceof Error ? err.message : undefined });
      });

    return commentData;
  }

  async updateComment(options: {
    comment: { body: CommentBody; metadata?: unknown };
    threadId: string;
    commentId: string;
  }): Promise<void> {
    const thread = this.threads.get(options.threadId);
    let prevBody: CommentBody | undefined;
    let prevUpdatedAt: Date | undefined;
    if (thread) {
      const comment = thread.comments.find((c) => c.id === options.commentId);
      if (comment && !comment.deletedAt) {
        prevBody = (comment as { body: CommentBody }).body;
        prevUpdatedAt = comment.updatedAt;
        (comment as { body: CommentBody }).body = options.comment.body;
        comment.updatedAt = new Date();
      }
      this.notify();
    }

    this.client.comment.updateComment
      .mutate({
        workspaceSlug: this.workspaceSlug,
        threadId: options.threadId,
        commentId: options.commentId,
        body: options.comment.body,
        metadata: options.comment.metadata,
      })
      .catch((err: unknown) => {
        const t = this.threads.get(options.threadId);
        if (t && prevBody !== undefined) {
          const comment = t.comments.find((c) => c.id === options.commentId);
          if (comment) {
            (comment as { body: CommentBody }).body = prevBody;
            comment.updatedAt = prevUpdatedAt!;
            this.notify();
          }
        }
        toast.error('Failed to update comment', { description: err instanceof Error ? err.message : undefined });
      });
  }

  async deleteComment(options: { threadId: string; commentId: string }): Promise<void> {
    const thread = this.threads.get(options.threadId);
    if (!thread) return;

    const remaining = thread.comments.filter((c) => c.id !== options.commentId);
    if (remaining.length === 0) {
      await this.deleteThread({ threadId: options.threadId });
      return;
    }

    const prevThread = {
      ...thread,
      comments: thread.comments.map((c) => ({
        ...c,
        reactions: c.reactions.map((r) => ({ ...r, userIds: [...r.userIds] })),
      })),
    };
    this.threads.set(options.threadId, { ...thread, comments: remaining, updatedAt: new Date() });
    this.notify();

    this.client.comment.deleteComment
      .mutate({
        workspaceSlug: this.workspaceSlug,
        threadId: options.threadId,
        commentId: options.commentId,
      })
      .catch((err: unknown) => {
        this.threads.set(options.threadId, prevThread);
        this.notify();
        toast.error('Failed to delete comment', { description: err instanceof Error ? err.message : undefined });
      });
  }

  async deleteThread(options: { threadId: string }): Promise<void> {
    const prevThread = this.threads.get(options.threadId);
    this.threads.delete(options.threadId);
    this.notify();

    this.client.comment.deleteThread
      .mutate({
        workspaceSlug: this.workspaceSlug,
        threadId: options.threadId,
      })
      .catch((err: unknown) => {
        if (prevThread) {
          this.threads.set(options.threadId, prevThread);
          this.notify();
        }
        toast.error('Failed to delete thread', { description: err instanceof Error ? err.message : undefined });
      });
  }

  async resolveThread(options: { threadId: string }): Promise<void> {
    this.patchThread(options.threadId, () => ({
      resolved: true,
      resolvedBy: USER_ID,
      resolvedUpdatedAt: new Date(),
    }));

    this.client.comment.resolveThread
      .mutate({
        workspaceSlug: this.workspaceSlug,
        threadId: options.threadId,
      })
      .catch((err: unknown) => {
        this.patchThread(options.threadId, () => ({
          resolved: false,
          resolvedBy: undefined,
          resolvedUpdatedAt: undefined,
        }));
        toast.error('Failed to resolve thread', { description: err instanceof Error ? err.message : undefined });
      });
  }

  async unresolveThread(options: { threadId: string }): Promise<void> {
    const thread = this.threads.get(options.threadId);
    const prevResolvedBy = thread?.resolvedBy;
    const prevResolvedUpdatedAt = thread?.resolvedUpdatedAt;
    this.patchThread(options.threadId, () => ({
      resolved: false,
      resolvedBy: undefined,
      resolvedUpdatedAt: undefined,
    }));

    this.client.comment.unresolveThread
      .mutate({
        workspaceSlug: this.workspaceSlug,
        threadId: options.threadId,
      })
      .catch((err: unknown) => {
        this.patchThread(options.threadId, () => ({
          resolved: true,
          resolvedBy: prevResolvedBy,
          resolvedUpdatedAt: prevResolvedUpdatedAt,
        }));
        toast.error('Failed to unresolve thread', { description: err instanceof Error ? err.message : undefined });
      });
  }

  async addReaction(options: { threadId: string; commentId: string; emoji: string }): Promise<void> {
    const thread = this.threads.get(options.threadId);
    let wasNew = false;
    if (thread) {
      const comment = thread.comments.find((c) => c.id === options.commentId);
      if (comment) {
        const existing = comment.reactions.find((r) => r.emoji === options.emoji);
        if (existing) {
          if (!existing.userIds.includes(USER_ID)) existing.userIds.push(USER_ID);
        } else {
          wasNew = true;
          comment.reactions.push({ emoji: options.emoji, createdAt: new Date(), userIds: [USER_ID] });
        }
        this.notify();
      }
    }

    this.client.comment.addReaction
      .mutate({
        workspaceSlug: this.workspaceSlug,
        threadId: options.threadId,
        commentId: options.commentId,
        emoji: options.emoji,
      })
      .catch((err: unknown) => {
        const t = this.threads.get(options.threadId);
        if (t) {
          const comment = t.comments.find((c) => c.id === options.commentId);
          if (comment) {
            if (wasNew) {
              comment.reactions = comment.reactions.filter((r) => r.emoji !== options.emoji);
            } else {
              const r = comment.reactions.find((rx) => rx.emoji === options.emoji);
              if (r) r.userIds = r.userIds.filter((id) => id !== USER_ID);
            }
            this.notify();
          }
        }
        toast.error('Failed to add reaction', { description: err instanceof Error ? err.message : undefined });
      });
  }

  async deleteReaction(options: { threadId: string; commentId: string; emoji: string }): Promise<void> {
    type Reaction = CommentData['reactions'][number];
    const thread = this.threads.get(options.threadId);
    let prevReactions: Reaction[] | undefined;
    if (thread) {
      const comment = thread.comments.find((c) => c.id === options.commentId);
      if (comment) {
        prevReactions = comment.reactions.map((r) => ({ ...r, userIds: [...r.userIds] }));
        comment.reactions = comment.reactions
          .map((r) =>
            r.emoji === options.emoji ? { ...r, userIds: r.userIds.filter((id) => id !== USER_ID) } : r,
          )
          .filter((r) => r.userIds.length > 0);
        this.notify();
      }
    }

    this.client.comment.deleteReaction
      .mutate({
        workspaceSlug: this.workspaceSlug,
        threadId: options.threadId,
        commentId: options.commentId,
        emoji: options.emoji,
      })
      .catch((err: unknown) => {
        const t = this.threads.get(options.threadId);
        if (t && prevReactions !== undefined) {
          const comment = t.comments.find((c) => c.id === options.commentId);
          if (comment) {
            comment.reactions = prevReactions;
            this.notify();
          }
        }
        toast.error('Failed to remove reaction', { description: err instanceof Error ? err.message : undefined });
      });
  }

  getThread(threadId: string): ThreadData {
    const thread = this.threads.get(threadId);
    if (!thread) throw new Error(`Thread ${threadId} not found`);
    return thread;
  }

  getThreads(): Map<string, ThreadData> {
    return new Map(this.threads);
  }

  subscribe(cb: (threads: Map<string, ThreadData>) => void): () => void {
    this.subscribers.add(cb);
    return () => { this.subscribers.delete(cb); };
  }

  setThreadMetadata(threadId: string, anchor: Record<string, unknown>): void {
    const thread = this.threads.get(threadId);
    if (!thread) return;
    const prevMetadata = thread.metadata;
    thread.metadata = { ...(thread.metadata as Record<string, unknown> | undefined), ...anchor };
    this.client.comment.updateThreadMetadata
      .mutate({
        workspaceSlug: this.workspaceSlug,
        threadId,
        metadata: thread.metadata as Record<string, unknown>,
      })
      .catch((err: unknown) => {
        const t = this.threads.get(threadId);
        if (t) {
          t.metadata = prevMetadata;
        }
        toast.error('Failed to save comment anchor', { description: err instanceof Error ? err.message : undefined });
      });
  }
}
