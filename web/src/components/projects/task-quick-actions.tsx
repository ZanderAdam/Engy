'use client';

import { useState } from 'react';
import {
  RiMore2Line,
  RiDraftLine,
  RiFileTextLine,
  RiHammerLine,
  RiPlayLine,
  RiStopLine,
  RiCloudLine,
  RiChat3Line,
} from '@remixicon/react';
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { trpc } from '@/lib/trpc';
import { taskLabel } from '@/lib/plan-naming';
import { useStartTask } from '@/hooks/use-start-task';
import { useExecutionStatus } from '@/hooks/use-execution-status';
import { useTaskHasPlan } from '@/hooks/use-task-has-plan';
import { useTabId } from '@/components/tabs/tab-context';
import type { TaskStatus } from '@/lib/task-status';
import { toast } from 'sonner';

interface TaskQuickActionsProps {
  taskId: number;
  projectId: number | null;
  status: TaskStatus;
  needsPlan?: boolean;
  projectSlug?: string;
}

export function TaskQuickActions({
  taskId,
  projectId,
  status,
  needsPlan = true,
  projectSlug: projectSlugProp,
}: TaskQuickActionsProps) {
  const {
    disabled,
    launch,
    projectSlug: hookProjectSlug,
    workspace,
    startPlan,
    startImplement,
  } = useStartTask();
  const projectSlug = projectSlugProp ?? hookProjectSlug;
  const tabId = useTabId();

  const { taskSlug, hasPlan, planFilePath } = useTaskHasPlan(taskId, projectId);

  const [promptOpen, setPromptOpen] = useState(false);
  const [promptText, setPromptText] = useState('');

  const utils = trpc.useUtils();
  const updateTask = trpc.task.update.useMutation({
    onSuccess: () => {
      utils.task.get.invalidate();
      utils.task.list.invalidate();
      utils.task.listBySpecId.invalidate();
    },
    onError: () => {
      toast.error('Failed to update task');
    },
  });

  function maybePromote() {
    if (status === 'backlog' || status === 'todo') {
      updateTask.mutate({ id: taskId, status: 'in_progress' });
    }
  }

  function handlePlan(replan = false) {
    if (!projectSlug) return;
    startPlan({ taskId, taskSlug, planFilePath }, replan);
  }

  function handleImplement() {
    if (!projectSlug) return;
    if (startImplement({ taskId, taskSlug, planFilePath, needsPlan })) maybePromote();
  }

  function handleToggleNeedsPlan() {
    updateTask.mutate({ id: taskId, needsPlan: !needsPlan });
  }

  function handlePromptSubmit() {
    if (disabled || !taskSlug || !promptText.trim()) return;
    const prompt = `${promptText.trim()}\n\nTask: ${taskSlug}`;
    launch({ prompt, scopeLabel: `prompt: ${taskLabel(taskId)}`, taskId });
    maybePromote();
    setPromptOpen(false);
    setPromptText('');
  }

  const { isActive, start: startExecution, stop: stopExecution } = useExecutionStatus('task', taskId);
  const remoteEnabled = workspace?.remoteEnabled ?? false;

  const showImplement = !needsPlan || hasPlan;

  const tooltip = disabled
    ? 'No project directory'
    : showImplement
      ? 'Start Implementing'
      : 'Start Planning';

  return (
    <div className="flex items-center" onClick={(e) => e.stopPropagation()}>
      <TooltipProvider delayDuration={300}>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={tooltip}
              className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
              disabled={disabled || isActive}
              onClick={showImplement ? handleImplement : () => handlePlan()}
            >
              {showImplement ? (
                <RiHammerLine className="size-3" />
              ) : (
                <RiDraftLine className="size-3" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            <p>{tooltip}</p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>

      <DropdownMenu>
        <TooltipProvider delayDuration={300}>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="More task actions"
                  className="shrink-0 text-muted-foreground transition-colors hover:text-foreground data-[state=open]:text-foreground"
                >
                  <RiMore2Line className="size-3" />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              <p>More task actions</p>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <DropdownMenuContent align="start" onClick={(e) => e.stopPropagation()}>
          {isActive ? (
            <DropdownMenuItem onClick={stopExecution}>
              <RiStopLine className="size-4" />
              Stop Execution
            </DropdownMenuItem>
          ) : (
            <>
              <DropdownMenuItem disabled={disabled} onClick={() => startExecution()}>
                <RiPlayLine className="size-4" />
                Execute in Background
              </DropdownMenuItem>
              {remoteEnabled && (
                <DropdownMenuItem
                  disabled={disabled}
                  onClick={() => startExecution({ remote: true })}
                >
                  <RiCloudLine className="size-4" />
                  Execute Remotely
                </DropdownMenuItem>
              )}
              <DropdownMenuItem disabled={disabled || !taskSlug} onClick={() => setPromptOpen(true)}>
                <RiChat3Line className="size-4" />
                Start with prompt
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuSeparator />
          {needsPlan && hasPlan && (
            <>
              <DropdownMenuItem
                onClick={() =>
                  window.dispatchEvent(
                    new CustomEvent('task:open', { detail: { taskId, tab: 'plan', tabId } }),
                  )
                }
              >
                <RiFileTextLine className="size-4" />
                View Plan
              </DropdownMenuItem>
              <DropdownMenuItem disabled={disabled} onClick={() => handlePlan(true)}>
                <RiDraftLine className="size-4" />
                Replan
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem onClick={handleToggleNeedsPlan}>
            {needsPlan ? 'Skip planning' : 'Require planning'}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={promptOpen} onOpenChange={setPromptOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Start with prompt</DialogTitle>
            <DialogDescription>Enter a prompt to start working on {taskSlug}</DialogDescription>
          </DialogHeader>
          <Textarea
            autoFocus
            value={promptText}
            onChange={(e) => setPromptText(e.target.value)}
            placeholder="What would you like to do?"
            rows={4}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && promptText.trim()) {
                handlePromptSubmit();
              }
            }}
          />
          <DialogFooter>
            <Button onClick={handlePromptSubmit} disabled={!promptText.trim()}>
              Start
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
