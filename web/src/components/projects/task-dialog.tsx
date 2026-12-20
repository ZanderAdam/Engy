'use client';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { trpc } from '@/lib/trpc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  DynamicDocumentEditor,
  type DocumentEditorHandle,
} from '@/components/editor/dynamic-document-editor';
import { EngyThreadStore } from '@/components/editor/document-editor';
import { PlanActions } from './plan-actions';
import { QuestionAnswerPanel } from '@/components/questions/question-answer-panel';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { taskStatusOptions, taskStatusColors } from './task-status-badge';
import { RiAddLine, RiCloseLine, RiDeleteBinLine, RiQuestionLine } from '@remixicon/react';
import { toast } from 'sonner';
import { useExecutionStatus } from '@/hooks/use-execution-status';
import { useTaskHasPlan } from '@/hooks/use-task-has-plan';
import { useStartTask } from '@/hooks/use-start-task';
import { taskLabel, taskPlanSlug } from '@/lib/plan-naming';
import { tasksThatWouldCreateCycle } from '@/lib/task-dependency-graph';
import { ExecutionTab } from './execution-tab';
import { TaskSessionsTab } from './task-sessions-tab';
import { TaskPrLinks } from './task-pr-links';
import { taskPrs } from './task-sessions-model';
import { TaskPlacementFields } from './task-placement-fields';
import type { TaskPlacement } from './task-placement';

const UNPLACED: TaskPlacement = { milestoneRef: null, taskGroupId: null };

function placementOf(task: TaskPlacement): TaskPlacement {
  return { milestoneRef: task.milestoneRef, taskGroupId: task.taskGroupId };
}

// ── Create mode ──────────────────────────────────────────────────────

interface CreateProps {
  mode: 'create';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId?: number;
  specId?: string;
  onCreated?: () => void;
}

// ── Edit mode ────────────────────────────────────────────────────────

type TaskDialogTab = 'description' | 'plan' | 'execution' | 'sessions' | 'questions';

interface EditProps {
  mode: 'edit';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  taskId: number;
  /** Explicit tab to open on. Overrides the subStatus-based default. */
  initialTab?: TaskDialogTab;
}

type TaskDialogProps = CreateProps | EditProps;

export function TaskDialog(props: TaskDialogProps) {
  if (props.mode === 'edit') {
    return <EditTask key={props.taskId} {...props} />;
  }
  return <CreateTask {...props} />;
}

function useTaskProjectContext(projectId?: number) {
  const { data: project } = trpc.project.get.useQuery({ id: projectId! }, { enabled: !!projectId });
  const { data: workspaces } = trpc.workspace.list.useQuery();

  return useMemo(() => {
    if (!project || !workspaces) {
      return {
        mentionDirs: undefined,
        workspaceId: undefined as number | undefined,
        workspaceSlug: undefined as string | undefined,
        projectSlug: undefined as string | undefined,
        projectName: undefined as string | undefined,
        workspaceName: undefined as string | undefined,
      };
    }
    const workspace = workspaces.find((w) => w.id === project.workspaceId);
    const dirs = [
      ...((workspace?.repos as string[] | undefined) ?? []),
      ...(project.projectDir ? [project.projectDir] : []),
    ];
    return {
      mentionDirs: dirs.length > 0 ? dirs : undefined,
      workspaceId: project.workspaceId,
      workspaceSlug: workspace?.slug,
      projectSlug: project.slug,
      projectName: project.name,
      workspaceName: workspace?.name,
    };
  }, [project, workspaces]);
}

// ── Create ───────────────────────────────────────────────────────────

function createAndStartHint(disabled: boolean, needsPlan: boolean): string {
  if (disabled) return 'Needs a project with a directory and a workspace repo';
  if (needsPlan) return 'Create the task and plan it in a new terminal';
  return 'Create the task and implement it in a new terminal';
}

function CreateTask({ open, onOpenChange, projectId, specId, onCreated }: CreateProps) {
  const titleRef = useRef<HTMLInputElement>(null);
  const [hasTitle, setHasTitle] = useState(false);
  const descriptionRef = useRef('');
  const { mentionDirs, workspaceSlug, projectSlug, projectName, workspaceName } =
    useTaskProjectContext(projectId);
  const taskStarter = useStartTask({ workspaceSlug, projectSlug });
  const startDisabled = !workspaceSlug || !projectSlug || taskStarter.disabled;
  const [type, setType] = useState<'ai' | 'human'>('human');
  const [importance, setImportance] = useState<'important' | 'not_important'>('not_important');
  const [urgency, setUrgency] = useState<'urgent' | 'not_urgent'>('not_urgent');
  const [needsPlan, setNeedsPlan] = useState(true);
  const [blockedBy, setBlockedBy] = useState<number[]>([]);
  const [placement, setPlacement] = useState<TaskPlacement>(UNPLACED);

  const { data: projectTasks } = trpc.task.list.useQuery(
    { projectId: projectId! },
    { enabled: !!projectId && open },
  );
  const createTask = trpc.task.create.useMutation({
    onSuccess: () => {
      if (titleRef.current) titleRef.current.value = '';
      setHasTitle(false);
      descriptionRef.current = '';
      setType('human');
      setImportance('not_important');
      setUrgency('not_urgent');
      setNeedsPlan(true);
      setBlockedBy([]);
      setPlacement(UNPLACED);
      onCreated?.();
    },
  });

  function taskInput(titleValue: string) {
    return {
      projectId,
      specId,
      title: titleValue,
      description: descriptionRef.current.trim() || undefined,
      type,
      importance,
      urgency,
      needsPlan,
      blockedBy,
      milestoneRef: placement.milestoneRef ?? undefined,
      taskGroupId: placement.taskGroupId ?? undefined,
    };
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const titleValue = titleRef.current?.value?.trim() ?? '';
    if (!titleValue) return;
    createTask.mutate(taskInput(titleValue));
  }

  async function handleCreateAndStart() {
    const titleValue = titleRef.current?.value?.trim() ?? '';
    if (!titleValue || !workspaceSlug) return;
    let taskId: number;
    try {
      // in_progress keeps server auto-start from running the task a second time.
      const task = await createTask.mutateAsync({
        ...taskInput(titleValue),
        status: 'in_progress',
      });
      taskId = task.id;
    } catch (err) {
      toast.error('Failed to create task', { description: (err as Error).message });
      return;
    }
    const start = { taskId, taskSlug: taskPlanSlug(workspaceSlug, taskId), planFilePath: '' };
    const started = needsPlan
      ? taskStarter.startPlan(start)
      : taskStarter.startImplement({ ...start, needsPlan: false });
    if (!started) {
      toast.error(`Created ${taskLabel(taskId)}, but its terminal could not start`, {
        description: 'Start it from the task card.',
      });
    }
  }

  const availableTasks = useMemo(
    () => projectTasks?.filter((t) => !blockedBy.includes(t.id)) ?? [],
    [projectTasks, blockedBy],
  );
  const handleBlockedByAdd = useCallback((id: number) => setBlockedBy((prev) => [...prev, id]), []);
  const handleBlockedByRemove = useCallback(
    (id: number) => setBlockedBy((prev) => prev.filter((x) => x !== id)),
    [],
  );
  const handleDescriptionSave = useCallback((md: string) => {
    descriptionRef.current = md;
  }, []);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[90vh] w-[90vw] max-w-[1400px] flex-col gap-0 p-4 sm:max-w-[1400px] [&>*]:min-w-0">
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>New Task</DialogTitle>
            {projectName ? (
              <DialogDescription>
                In {workspaceName} / {projectName}
              </DialogDescription>
            ) : (
              <DialogDescription className="sr-only">Create a new task</DialogDescription>
            )}
          </DialogHeader>

          <div className="flex flex-col gap-3 py-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="task-title">Title</Label>
              <Input
                id="task-title"
                ref={titleRef}
                defaultValue=""
                onChange={(e) => setHasTitle(!!e.target.value.trim())}
                placeholder="Task title"
                autoFocus
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label>Description</Label>
              <div className="min-h-[200px] max-h-[50vh] overflow-auto border border-border">
                {open && (
                  <DynamicDocumentEditor
                    initialMarkdown=""
                    onSave={handleDescriptionSave}
                    mentionDirs={mentionDirs}
                  />
                )}
              </div>
            </div>

            <div className="flex items-center gap-4">
              <FieldRow
                type={type}
                importance={importance}
                urgency={urgency}
                needsPlan={needsPlan}
                onTypeChange={setType}
                onImportanceChange={setImportance}
                onUrgencyChange={setUrgency}
                onNeedsPlanChange={setNeedsPlan}
              />

              {projectId && (
                <TaskPlacementFields
                  projectId={projectId}
                  value={placement}
                  onChange={setPlacement}
                />
              )}
            </div>

            {projectTasks && projectTasks.length > 0 && (
              <BlockedBySelector
                blockedBy={blockedBy}
                availableTasks={availableTasks}
                onAdd={handleBlockedByAdd}
                onRemove={handleBlockedByRemove}
              />
            )}
          </div>

          <DialogFooter>
            {projectId !== undefined && (
              <Button
                type="button"
                variant="outline"
                disabled={!hasTitle || createTask.isPending || startDisabled}
                title={createAndStartHint(startDisabled, needsPlan)}
                onClick={handleCreateAndStart}
              >
                Create and start
              </Button>
            )}
            <Button type="submit" disabled={!hasTitle || createTask.isPending}>
              {createTask.isPending ? 'Creating...' : 'Create'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Edit ─────────────────────────────────────────────────────────────

function EditTask({ open, onOpenChange, taskId, initialTab }: EditProps) {
  const { data: task } = trpc.task.get.useQuery({ id: taskId }, { enabled: open });
  const { mentionDirs, workspaceSlug, projectSlug } = useTaskProjectContext(
    task?.projectId ?? undefined,
  );

  const { taskSlug, hasPlan, planFilePath, resolved: planLookupResolved } = useTaskHasPlan(
    taskId,
    task?.projectId,
  );

  const { data: planData } = trpc.project.readFile.useQuery(
    { workspaceSlug: workspaceSlug!, projectSlug: projectSlug!, filePath: planFilePath },
    { enabled: hasPlan && !!workspaceSlug && !!projectSlug },
  );

  const { status: executionStatus, sessionId, completionSummary } = useExecutionStatus(
    'task',
    taskId,
  );
  const hasExecution = !!sessionId;

  const { data: taskSessions, dataUpdatedAt: taskSessionsFetchedAt } =
    trpc.task.listSessions.useQuery({ id: taskId }, { enabled: open });
  const sessionCount = taskSessions?.length ?? 0;
  const prs = useMemo(() => taskPrs(taskSessions ?? []), [taskSessions]);

  const { data: taskQuestions } = trpc.question.list.useQuery(
    { taskId, unanswered: true },
    { enabled: open },
  );
  const hasQuestions = (taskQuestions?.length ?? 0) > 0;
  const unansweredQuestionCount = taskQuestions?.length ?? 0;

  const titleRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState(task?.status ?? '');
  const [type, setType] = useState<'ai' | 'human'>((task?.type as 'ai' | 'human') ?? 'human');
  const [importance, setImportance] = useState<'important' | 'not_important'>(
    (task?.importance as 'important' | 'not_important') ?? 'not_important',
  );
  const [urgency, setUrgency] = useState<'urgent' | 'not_urgent'>(
    (task?.urgency as 'urgent' | 'not_urgent') ?? 'not_urgent',
  );
  const [needsPlan, setNeedsPlan] = useState(task?.needsPlan ?? true);
  const [initialDescription, setInitialDescription] = useState(task?.description ?? '');
  const descriptionRef = useRef(task?.description ?? '');
  const [blockedBy, setBlockedBy] = useState<number[]>(task?.blockedBy ?? []);
  const [placement, setPlacement] = useState<TaskPlacement>(
    task ? placementOf(task) : UNPLACED,
  );
  const [dirty, setDirty] = useState(false);
  const [titleEmpty, setTitleEmpty] = useState(() => !!task && !task.title.trim());
  const [initialized, setInitialized] = useState(!!task);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<string>('description');
  const [tabInitialized, setTabInitialized] = useState(false);
  const [planMarkdown, setPlanMarkdown] = useState('');
  const [planMarkdownInitialized, setPlanMarkdownInitialized] = useState(false);

  if (task && !initialized) {
    setInitialized(true);
    setStatus(task.status);
    setType(task.type as 'ai' | 'human');
    setImportance((task.importance ?? 'not_important') as 'important' | 'not_important');
    setUrgency((task.urgency ?? 'not_urgent') as 'urgent' | 'not_urgent');
    setNeedsPlan(task.needsPlan ?? true);
    setInitialDescription(task.description || '');
    setBlockedBy(task.blockedBy ?? []);
    setPlacement(placementOf(task));
  }

  // Pick initial active tab. An explicit `initialTab` prop wins — e.g. the
  // View Plan quick action forces the Plan tab regardless of subStatus.
  // Otherwise prioritize the `plan_review` signal from the task itself so we
  // don't flash the Description tab while projectWithPlans is still in
  // flight. For the execution fallback we do need projectWithPlans to know
  // whether a plan exists.
  if (!tabInitialized && task) {
    if (initialTab) {
      setTabInitialized(true);
      setActiveTab(initialTab);
    } else if (task.subStatus === 'plan_review') {
      setTabInitialized(true);
      setActiveTab('plan');
    } else if (planLookupResolved) {
      setTabInitialized(true);
      if (hasExecution && !hasPlan) {
        setActiveTab('execution');
      }
    }
  }

  // Seed planMarkdown once the plan file loads so PlanActions has something to
  // push/export before the user edits anything. A ref mirrors the state so
  // PlanActions can read the latest markdown synchronously via a stable
  // getPlanMarkdown callback without recreating it on every autosave.
  if (!planMarkdownInitialized && planData?.content !== undefined) {
    setPlanMarkdownInitialized(true);
    setPlanMarkdown(planData.content);
  }
  const planMarkdownRef = useRef(planMarkdown);
  useEffect(() => {
    planMarkdownRef.current = planMarkdown;
  }, [planMarkdown]);

  // Imperative handle into the plan editor so action buttons can flush any
  // pending debounced autosave before pushing content to the daemon.
  const planEditorRef = useRef<DocumentEditorHandle | null>(null);
  const getLatestPlanMarkdown = useCallback(() => {
    const flushed = planEditorRef.current?.flush();
    return flushed ?? planMarkdownRef.current;
  }, []);

  const threadStore = useMemo(() => {
    if (!workspaceSlug || !projectSlug || !taskSlug || !hasPlan) return null;
    return new EngyThreadStore(workspaceSlug, `${projectSlug}/${planFilePath}`);
  }, [workspaceSlug, projectSlug, taskSlug, hasPlan, planFilePath]);

  const planCommentScope = useMemo(
    () =>
      threadStore
        ? { workspaceSlug: threadStore.workspaceSlug, documentPath: threadStore.documentPath }
        : null,
    [threadStore],
  );

  type PlanThreads = ReturnType<EngyThreadStore['getThreads']>;
  const [planThreads, setPlanThreads] = useState<PlanThreads>(() => new Map());
  const [threadStoreReady, setThreadStoreReady] = useState(false);
  // Render-phase sync: when the thread store identity changes, seed planThreads
  // from its current snapshot. The effect below handles subsequent updates via
  // subscribe. Using a ref guard keeps this idempotent across re-renders.
  const seededStoreRef = useRef<EngyThreadStore | null>(null);
  if (threadStore !== seededStoreRef.current) {
    seededStoreRef.current = threadStore;
    setPlanThreads(threadStore ? threadStore.getThreads() : new Map());
    setThreadStoreReady(false);
  }
  useEffect(() => {
    if (!threadStore) {
      return;
    }
    let cancelled = false;
    // EngyThreadStore loads from the DB asynchronously; wait for it before
    // enabling comment-driven actions so the "No comments to send" tooltip
    // doesn't flicker while the initial fetch is in flight.
    threadStore.ready.then(() => {
      if (cancelled) return;
      setPlanThreads(threadStore.getThreads());
      setThreadStoreReady(true);
    });
    const unsubscribe = threadStore.subscribe(setPlanThreads);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [threadStore]);

  const { data: projectTasks } = trpc.task.list.useQuery(
    { projectId: task?.projectId ?? 0 },
    { enabled: !!task?.projectId },
  );

  const utils = trpc.useUtils();
  const writePlan = trpc.project.writeFile.useMutation({
    onSuccess: () =>
      utils.project.readFile.invalidate({
        workspaceSlug: workspaceSlug!,
        projectSlug: projectSlug!,
        filePath: planFilePath,
      }),
    onError: () => toast.error('Failed to save plan'),
  });

  function handlePlanSave(md: string) {
    if (!workspaceSlug || !projectSlug) return;
    setPlanMarkdown(md);
    writePlan.mutate({ workspaceSlug, projectSlug, filePath: planFilePath, content: md });
  }
  const updateTask = trpc.task.update.useMutation({
    onSuccess: () => {
      setDirty(false);
      utils.task.get.invalidate();
      utils.task.list.invalidate();
      utils.task.listBySpecId.invalidate();
    },
    onError: (err) => toast.error(`Failed to save task: ${err.message}`),
  });

  const deleteTask = trpc.task.delete.useMutation({
    onSuccess: () => {
      utils.task.list.invalidate();
      utils.task.listBySpecId.invalidate();
      onOpenChange(false);
    },
  });

  function handleSave() {
    if (!task) return;
    updateTask.mutate({
      id: task.id,
      title: titleRef.current?.value ?? task.title,
      status: status as (typeof taskStatusOptions)[number],
      type,
      importance,
      urgency,
      needsPlan,
      description: descriptionRef.current,
      blockedBy,
      milestoneRef: placement.milestoneRef,
      taskGroupId: placement.taskGroupId,
    });
  }

  const handleTypeChange = useCallback((v: 'ai' | 'human') => {
    setType(v);
    setDirty(true);
  }, []);
  const handleImportanceChange = useCallback((v: 'important' | 'not_important') => {
    setImportance(v);
    setDirty(true);
  }, []);
  const handleUrgencyChange = useCallback((v: 'urgent' | 'not_urgent') => {
    setUrgency(v);
    setDirty(true);
  }, []);
  const handleNeedsPlanChange = useCallback((v: boolean) => {
    setNeedsPlan(v);
    setDirty(true);
  }, []);
  const handlePlacementChange = useCallback((next: TaskPlacement) => {
    setPlacement(next);
    setDirty(true);
  }, []);
  const handleBlockedByAdd = useCallback((id: number) => {
    setBlockedBy((prev) => [...prev, id]);
    setDirty(true);
  }, []);
  const handleBlockedByRemove = useCallback((id: number) => {
    setBlockedBy((prev) => prev.filter((x) => x !== id));
    setDirty(true);
  }, []);
  const handleDescriptionSave = useCallback((md: string) => {
    descriptionRef.current = md;
    setDirty(true);
  }, []);

  const availableTasks = useMemo(() => {
    if (!projectTasks) return [];
    const cyclic = tasksThatWouldCreateCycle(taskId, projectTasks);
    return projectTasks.filter(
      (t) => t.id !== taskId && !blockedBy.includes(t.id) && !cyclic.has(t.id),
    );
  }, [projectTasks, taskId, blockedBy]);

  useEffect(() => {
    descriptionRef.current = initialDescription;
  }, [initialDescription]);

  const descriptionEditor = useMemo(
    () => (
      <div className="min-h-[200px] max-h-[50vh] overflow-auto border border-border">
        <DynamicDocumentEditor
          initialMarkdown={initialDescription}
          onSave={handleDescriptionSave}
          mentionDirs={mentionDirs}
        />
      </div>
    ),
    [initialDescription, mentionDirs, handleDescriptionSave],
  );

  if (!task) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex h-[90vh] w-[90vw] max-w-[1400px] flex-col gap-0 p-4 sm:max-w-[1400px] [&>*]:min-w-0">
          <DialogHeader>
            <DialogTitle>Loading...</DialogTitle>
            <DialogDescription className="sr-only">Loading task details</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[90vh] w-[90vw] max-w-[1400px] flex-col gap-0 p-4 sm:max-w-[1400px] [&>*]:min-w-0">
        <DialogHeader>
          <DialogTitle className="sr-only">Edit Task</DialogTitle>
          <DialogDescription className="sr-only">Edit task details and settings</DialogDescription>
          <Input
            ref={titleRef}
            defaultValue={task.title}
            aria-label="Task title"
            aria-invalid={titleEmpty}
            onChange={(e) => {
              setDirty(true);
              setTitleEmpty(!e.target.value.trim());
            }}
            className="mt-6 text-lg font-semibold"
          />
          <TaskPrLinks prs={prs} />
        </DialogHeader>

        <Tabs
          value={activeTab}
          onValueChange={setActiveTab}
          className="min-h-0 flex-1 overflow-hidden"
        >
          <TabsList variant="line">
            <TabsTrigger value="description">Description</TabsTrigger>
            {hasPlan && <TabsTrigger value="plan">Plan</TabsTrigger>}
            {hasExecution && <TabsTrigger value="execution">Execution</TabsTrigger>}
            {sessionCount > 0 && (
              <TabsTrigger value="sessions">Sessions ({sessionCount})</TabsTrigger>
            )}
            {hasQuestions && (
              <TabsTrigger value="questions">
                <RiQuestionLine className="size-3.5 text-amber-400" />
                Questions ({unansweredQuestionCount})
              </TabsTrigger>
            )}
          </TabsList>
          <TabsContent value="description">
            <div className="flex flex-col gap-4">
              <div className="flex items-center gap-4">
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-medium">Status</label>
                  <Select
                    value={status}
                    onValueChange={(v) => {
                      setStatus(v);
                      setDirty(true);
                    }}
                  >
                    <SelectTrigger className="h-7 w-36 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {taskStatusOptions.map((s) => (
                        <SelectItem key={s} value={s}>
                          {s.replace('_', ' ')}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <FieldRow
                  type={type}
                  importance={importance}
                  urgency={urgency}
                  needsPlan={needsPlan}
                  onTypeChange={handleTypeChange}
                  onImportanceChange={handleImportanceChange}
                  onUrgencyChange={handleUrgencyChange}
                  onNeedsPlanChange={handleNeedsPlanChange}
                />

                {task.projectId && (
                  <TaskPlacementFields
                    projectId={task.projectId}
                    value={placement}
                    onChange={handlePlacementChange}
                  />
                )}
              </div>

              {descriptionEditor}

              <BlockedBySelector
                blockedBy={blockedBy}
                availableTasks={availableTasks}
                onAdd={handleBlockedByAdd}
                onRemove={handleBlockedByRemove}
              />
            </div>
          </TabsContent>
          {hasPlan && (
            <TabsContent value="plan" className="flex min-h-0 flex-col gap-3">
              <div className="min-h-0 flex-1 overflow-auto border border-border">
                {planData && threadStore && taskSlug && (
                  <DynamicDocumentEditor
                    key={taskSlug}
                    ref={planEditorRef}
                    initialMarkdown={planData.content}
                    onSave={handlePlanSave}
                    comments
                    threadStore={threadStore}
                    filePath={`${projectSlug}/${planFilePath}`}
                    mentionDirs={mentionDirs}
                  />
                )}
              </div>
              {taskSlug && (
                <PlanActions
                  taskId={taskId}
                  planFilePath={planFilePath}
                  threads={planThreads}
                  commentScope={planCommentScope}
                  threadsReady={threadStoreReady}
                  getMarkdown={getLatestPlanMarkdown}
                />
              )}
            </TabsContent>
          )}
          {hasExecution && (
            <TabsContent value="execution">
              <ExecutionTab
                scope="task"
                scopeId={taskId}
                sessionId={sessionId!}
                status={executionStatus}
                completionSummary={completionSummary}
              />
            </TabsContent>
          )}
          {sessionCount > 0 && (
            <TabsContent value="sessions">
              <TaskSessionsTab
                taskId={taskId}
                sessions={taskSessions ?? []}
                fetchedAt={taskSessionsFetchedAt}
                onLeave={() => onOpenChange(false)}
              />
            </TabsContent>
          )}
          {hasQuestions && (
            <TabsContent value="questions">
              <QuestionAnswerPanel questions={taskQuestions ?? []} />
            </TabsContent>
          )}
        </Tabs>

        <DialogFooter>
          <Button
            variant="outline"
            size="sm"
            className="text-destructive hover:bg-destructive/10"
            onClick={() => setDeleteConfirmOpen(true)}
          >
            <RiDeleteBinLine className="mr-1 size-3" />
            Delete
          </Button>
          <Button
            size="sm"
            disabled={!dirty || titleEmpty || updateTask.isPending}
            onClick={handleSave}
          >
            {updateTask.isPending ? 'Saving...' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>

      <AlertDialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete task?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete &ldquo;{task.title}&rdquo;. This action cannot be
              undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deleteTask.mutate({ id: task.id })}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}

// ── Shared ───────────────────────────────────────────────────────────

const FieldRow = memo(function FieldRow({
  type,
  importance,
  urgency,
  needsPlan,
  onTypeChange,
  onImportanceChange,
  onUrgencyChange,
  onNeedsPlanChange,
}: {
  type: 'ai' | 'human';
  importance: 'important' | 'not_important';
  urgency: 'urgent' | 'not_urgent';
  needsPlan: boolean;
  onTypeChange: (v: 'ai' | 'human') => void;
  onImportanceChange: (v: 'important' | 'not_important') => void;
  onUrgencyChange: (v: 'urgent' | 'not_urgent') => void;
  onNeedsPlanChange: (v: boolean) => void;
}) {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label>Type</Label>
        <Select value={type} onValueChange={(v) => onTypeChange(v as 'ai' | 'human')}>
          <SelectTrigger className="h-7 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="human">Human</SelectItem>
            <SelectItem value="ai">AI</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label>Importance</Label>
        <Select
          value={importance}
          onValueChange={(v) => onImportanceChange(v as 'important' | 'not_important')}
        >
          <SelectTrigger className="h-7 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="important">Important</SelectItem>
            <SelectItem value="not_important">Not Important</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label>Urgency</Label>
        <Select
          value={urgency}
          onValueChange={(v) => onUrgencyChange(v as 'urgent' | 'not_urgent')}
        >
          <SelectTrigger className="h-7 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="urgent">Urgent</SelectItem>
            <SelectItem value="not_urgent">Not Urgent</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label>Needs Plan</Label>
        <Select
          value={needsPlan ? 'yes' : 'no'}
          onValueChange={(v) => onNeedsPlanChange(v === 'yes')}
        >
          <SelectTrigger className="h-7 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="yes">Yes</SelectItem>
            <SelectItem value="no">No</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </>
  );
});

const BlockedBySelector = memo(function BlockedBySelector({
  blockedBy,
  availableTasks,
  onAdd,
  onRemove,
}: {
  blockedBy: number[];
  availableTasks: { id: number; title: string; status: string }[];
  onAdd: (id: number) => void;
  onRemove: (id: number) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-xs font-medium">Blocked By</label>
      {blockedBy.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {blockedBy.map((id) => (
            <BlockerBadge key={id} taskId={id} onRemove={() => onRemove(id)} />
          ))}
        </div>
      )}
      {availableTasks.length > 0 && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button variant="outline" size="sm" className="h-7 w-fit gap-1 text-xs">
              <RiAddLine className="size-3" />
              Add blocker...
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-64 p-0" align="start">
            <Command>
              <CommandInput placeholder="Filter tasks..." className="h-8 text-xs" />
              <CommandList>
                <CommandEmpty>No tasks found.</CommandEmpty>
                <CommandGroup>
                  {availableTasks.map((t) => (
                    <CommandItem
                      key={t.id}
                      value={`${t.id} ${t.title}`}
                      onSelect={() => {
                        onAdd(t.id);
                        setOpen(false);
                      }}
                      className="text-xs"
                    >
                      <span className="text-muted-foreground">#{t.id}</span> {t.title}
                    </CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
});

function BlockerBadge({ taskId, onRemove }: { taskId: number; onRemove: () => void }) {
  const { data: task } = trpc.task.get.useQuery({ id: taskId });

  return (
    <Badge
      variant="outline"
      className={cn('text-[10px] gap-1', task ? taskStatusColors[task.status] : '')}
    >
      #{taskId} {task?.title ?? '...'}
      <button type="button" onClick={onRemove} className="ml-0.5 hover:text-destructive">
        <RiCloseLine className="size-3" />
      </button>
    </Badge>
  );
}
