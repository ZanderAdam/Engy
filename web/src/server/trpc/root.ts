import { router } from './trpc';
import { workspaceRouter } from './routers/workspace';
import { projectRouter } from './routers/project';
import { milestoneRouter } from './routers/milestone';
import { taskGroupRouter } from './routers/task-group';
import { taskRouter } from './routers/task';
import { commentRouter } from './routers/comment';
import { dirRouter } from './routers/dir';
import { diffRouter } from './routers/diff';
import { fileRouter } from './routers/file';
import { executionRouter } from './routers/execution';
import { questionRouter } from './routers/question';
import { worktreeRouter } from './routers/worktree';
import { memoryRouter } from './routers/memory';
import { searchRouter } from './routers/search';
import { prRouter } from './routers/pr';
import { terminalRouter } from './routers/terminal';
import { usageRouter } from './routers/usage';
import { githubRouter } from './routers/github';
import { inboxRouter } from './routers/inbox';
import { reviewRouter } from './routers/review';
import { modRouter } from './routers/mod';
import { mediaRouter } from './routers/media';

export const appRouter = router({
  workspace: workspaceRouter,
  project: projectRouter,
  milestone: milestoneRouter,
  taskGroup: taskGroupRouter,
  task: taskRouter,
  comment: commentRouter,
  dir: dirRouter,
  diff: diffRouter,
  file: fileRouter,
  execution: executionRouter,
  question: questionRouter,
  worktree: worktreeRouter,
  memory: memoryRouter,
  search: searchRouter,
  pr: prRouter,
  terminal: terminalRouter,
  usage: usageRouter,
  github: githubRouter,
  inbox: inboxRouter,
  review: reviewRouter,
  mod: modRouter,
  media: mediaRouter,
});

/** @public Used by tRPC client setup */
export type AppRouter = typeof appRouter;
