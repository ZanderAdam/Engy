'use client';

import { trpc } from '@/lib/trpc';
import { RiQuestionLine, RiTerminalLine } from '@remixicon/react';
import { useAllTerminals } from '@/hooks/use-all-terminals';
import { sessionToTab } from '@/components/terminal/session-to-tab';
import { resolveTerminalName } from '@/components/terminal/terminal-label';
import { questionListEntries, type QuestionGroup } from '@/components/questions/question-groups';

interface QuestionListProps {
  onSelect?: (group: QuestionGroup) => void;
}

export function QuestionList({ onSelect }: QuestionListProps) {
  const { data: groups } = trpc.question.unansweredGroups.useQuery();
  const entries = questionListEntries(groups ?? []);

  if (entries.length === 0) {
    return <p className="px-3 py-4 text-xs text-muted-foreground">No unanswered questions.</p>;
  }

  return (
    <div className="flex flex-col">
      {entries.map((entry) =>
        entry.kind === 'task' ? (
          <TaskQuestionEntry
            key={`task:${entry.taskId}`}
            taskId={entry.taskId}
            count={entry.count}
            onClick={() => onSelect?.({ taskId: entry.taskId })}
          />
        ) : (
          <SessionQuestionEntry
            key={`session:${entry.sessionId}`}
            sessionId={entry.sessionId}
            count={entry.count}
            onClick={() => onSelect?.({ sessionId: entry.sessionId })}
          />
        ),
      )}
    </div>
  );
}

export function UnansweredQuestionsSection({ onSelect }: QuestionListProps) {
  const { data: groups } = trpc.question.unansweredGroups.useQuery();
  if (questionListEntries(groups ?? []).length === 0) return null;

  return (
    <section aria-label="Unanswered questions" className="mb-1.5 border-b border-border pb-1.5">
      <p className="flex items-center gap-1.5 px-2 pt-2 pb-1 text-xs font-semibold text-foreground/80">
        <RiQuestionLine className="size-3 shrink-0 text-amber-400" />
        Questions
      </p>
      <QuestionList onSelect={onSelect} />
    </section>
  );
}

function EntryButton({
  icon,
  slug,
  title,
  count,
  onClick,
}: {
  icon: React.ReactNode;
  slug: string;
  title: string;
  count: number;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      className="flex items-center gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-muted"
      onClick={onClick}
    >
      {icon}
      <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{slug}</span>
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <span className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-400">
        {count}
      </span>
    </button>
  );
}

function TaskQuestionEntry({
  taskId,
  count,
  onClick,
}: {
  taskId: number;
  count: number;
  onClick?: () => void;
}) {
  const { data: task } = trpc.task.get.useQuery({ id: taskId });
  const { data: project } = trpc.project.get.useQuery(
    { id: task?.projectId ?? 0 },
    { enabled: !!task?.projectId },
  );
  const { data: workspaces } = trpc.workspace.list.useQuery();
  const workspace = workspaces?.find((w) => w.id === project?.workspaceId);
  const slug = workspace ? `${workspace.slug}-T${taskId}` : `T-${taskId}`;

  return (
    <EntryButton
      icon={<RiQuestionLine className="size-3.5 shrink-0 text-amber-400" />}
      slug={slug}
      title={task?.title ?? `Task #${taskId}`}
      count={count}
      onClick={onClick}
    />
  );
}

function SessionQuestionEntry({
  sessionId,
  count,
  onClick,
}: {
  sessionId: string;
  count: number;
  onClick?: () => void;
}) {
  const session = useAllTerminals()?.find((s) => s.sessionId === sessionId);
  const title = session ? resolveTerminalName(sessionToTab(session, '')) : 'Agent session';

  return (
    <EntryButton
      icon={<RiTerminalLine className="size-3.5 shrink-0 text-amber-400" />}
      slug={session?.projectSlug ?? session?.workspaceSlug ?? sessionId.slice(0, 8)}
      title={title}
      count={count}
      onClick={onClick}
    />
  );
}
