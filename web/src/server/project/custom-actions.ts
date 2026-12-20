import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { CUSTOM_ACTION_ICONS, type CustomActionIcon } from '@/lib/custom-actions';
import { dispatchFileRead } from '../ws/server';
import type { AppState } from '../trpc/context';

const REPO_ACTIONS_FILE = '.engy/actions.json';
const PROJECT_ACTIONS_FILE = 'actions.json';

const actionSchema = z.strictObject({
  label: z.string().trim().min(1, 'label must not be empty'),
  command: z.string().trim().min(1, 'command must not be empty'),
  icon: z.enum(CUSTOM_ACTION_ICONS).optional(),
  repo: z.string().optional(),
});

const actionsFileSchema = z.strictObject({
  actions: z.array(actionSchema),
});

type ParsedAction = z.infer<typeof actionSchema>;

interface CustomAction {
  label: string;
  command: string;
  icon?: CustomActionIcon;
  repo: string;
  sourcePath: string;
}

interface CustomActionError {
  sourcePath: string;
  message: string;
}

interface CustomActionsResult {
  actions: CustomAction[];
  errors: CustomActionError[];
}

type RepoResolution = { repo: string; error?: undefined } | { repo?: undefined; error: string };

const NO_ACTIONS: CustomActionsResult = { actions: [], errors: [] };

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const where = issue.path.join('.');
      return where ? `${where}: ${issue.message}` : issue.message;
    })
    .join('; ');
}

function parseActionsFile(
  content: string,
): { actions: ParsedAction[]; error?: undefined } | { actions?: undefined; error: string } {
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch (e) {
    return { error: `invalid JSON: ${errorMessage(e)}` };
  }
  const parsed = actionsFileSchema.safeParse(json);
  if (!parsed.success) return { error: formatIssues(parsed.error) };
  return { actions: parsed.data.actions };
}

function isNotFound(err: unknown): boolean {
  const message = errorMessage(err);
  return message.includes('ENOENT') || message.toLowerCase().includes('not found');
}

function actionKey(action: { repo: string; label: string }): string {
  return `${action.repo}\u0000${action.label}`;
}

function toActions(
  content: string,
  sourcePath: string,
  resolveRepo: (action: ParsedAction, index: number) => RepoResolution,
): CustomActionsResult {
  const parsed = parseActionsFile(content);
  if (parsed.error !== undefined) {
    return { actions: [], errors: [{ sourcePath, message: parsed.error }] };
  }

  const actions: CustomAction[] = [];
  const errors: CustomActionError[] = [];
  const seen = new Set<string>();
  parsed.actions.forEach((action, index) => {
    const resolved = resolveRepo(action, index);
    if (resolved.error !== undefined) {
      errors.push({ sourcePath, message: resolved.error });
      return;
    }
    const key = actionKey({ repo: resolved.repo, label: action.label });
    if (seen.has(key)) {
      errors.push({
        sourcePath,
        message: `actions.${index}.label: "${action.label}" is already used by another action for this repo`,
      });
      return;
    }
    seen.add(key);
    actions.push({ ...action, repo: resolved.repo, sourcePath });
  });
  return { actions, errors };
}

function cannotRead(sourcePath: string, err: unknown): CustomActionsResult {
  return { actions: [], errors: [{ sourcePath, message: `cannot read: ${errorMessage(err)}` }] };
}

async function loadRepoActions(repo: string, state: AppState): Promise<CustomActionsResult> {
  const sourcePath = path.join(repo, REPO_ACTIONS_FILE);
  let content: string;
  try {
    ({ content } = await dispatchFileRead(repo, REPO_ACTIONS_FILE, state));
  } catch (err) {
    if (isNotFound(err)) return NO_ACTIONS;
    return cannotRead(sourcePath, err);
  }

  return toActions(content, sourcePath, (action, index) => {
    if (action.repo !== undefined) {
      return {
        error: `actions.${index}.repo: only the project ${PROJECT_ACTIONS_FILE} may set repo; a repo action runs in its own repo`,
      };
    }
    return { repo };
  });
}

function loadProjectActions(projectAbsDir: string, repos: string[]): CustomActionsResult {
  const sourcePath = path.join(projectAbsDir, PROJECT_ACTIONS_FILE);
  let content: string;
  try {
    content = readFileSync(sourcePath, 'utf-8');
  } catch (err) {
    if (isNotFound(err)) return NO_ACTIONS;
    return cannotRead(sourcePath, err);
  }

  return toActions(content, sourcePath, (action, index) => {
    const repo = action.repo ?? repos[0];
    if (!repo) {
      return {
        error: `actions.${index}: the workspace has no repos, so the action has no directory to run in`,
      };
    }
    if (!repos.includes(repo)) {
      return {
        error: `actions.${index}.repo: "${repo}" is not a workspace repo (${repos.join(', ')})`,
      };
    }
    return { repo };
  });
}

export async function loadCustomActions(args: {
  repos: string[];
  projectAbsDir: string | null;
  state: AppState;
}): Promise<CustomActionsResult> {
  const repoResults = await Promise.all(
    args.repos.map((repo) => loadRepoActions(repo, args.state)),
  );
  const projectResult = args.projectAbsDir
    ? loadProjectActions(args.projectAbsDir, args.repos)
    : NO_ACTIONS;

  const overridden = new Set(projectResult.actions.map(actionKey));
  const repoActions = repoResults
    .flatMap((r) => r.actions)
    .filter((action) => !overridden.has(actionKey(action)));

  return {
    actions: [...repoActions, ...projectResult.actions],
    errors: [...repoResults.flatMap((r) => r.errors), ...projectResult.errors],
  };
}
