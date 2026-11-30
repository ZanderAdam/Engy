import type { TerminalActivityState } from '@engy/common';

// The "view" signal arrives as a relayed { t: 'ack' } (acknowledge); idle is
// also reached via user input (resetOnUserInput). suppressOutput() guards
// against reconnect/resize redraw bursts.
type ActivityEvent = 'start' | 'idle' | 'waiting' | 'done';

interface ActivityTracker {
  bumpActivity: (hasPrompt?: boolean) => void;
  handleBell: () => void;
  resetOnUserInput: () => void;
  acknowledge: () => void;
  getState: () => TerminalActivityState;
  suppressOutput: (ms: number) => void;
  dispose: () => void;
}

interface ActivityTrackerOptions {
  debounceMs: number;
  suppressMs: number;
  onActivity: (event: ActivityEvent) => void;
}

/**
 * Terminal activity state machine: idle → active → (done | waiting) → idle.
 * Two+ output chunks within the debounce window emit 'start'; when output goes
 * quiet for debounceMs the burst settles to 'waiting' (a bell or input-prompt
 * was seen) or 'done' (finished). User input returns it to idle.
 */
export function createActivityTracker({
  debounceMs,
  suppressMs,
  onActivity,
}: ActivityTrackerOptions): ActivityTracker {
  let chunkCount = 0;
  // Sticky "the program wants the user" flag (bell or input-prompt), held until
  // idle so trailing output can't downgrade 'waiting' to 'done'.
  let wantsInput = false;
  let current: TerminalActivityState = 'idle';
  let inactivityTimer: ReturnType<typeof setTimeout> | null = null;
  let suppressActivityUntil = Date.now() + suppressMs;

  function clearInactivityTimer() {
    if (inactivityTimer) {
      clearTimeout(inactivityTimer);
      inactivityTimer = null;
    }
  }

  function settleIdle() {
    if (current !== 'idle' || inactivityTimer) {
      clearInactivityTimer();
      chunkCount = 0;
      wantsInput = false;
      current = 'idle';
      onActivity('idle');
    }
  }

  function restartInactivityTimer() {
    clearInactivityTimer();
    inactivityTimer = setTimeout(() => {
      inactivityTimer = null;
      if (current === 'active') {
        current = wantsInput ? 'waiting' : 'done';
        onActivity(current);
      }
      chunkCount = 0;
    }, debounceMs);
  }

  function bumpActivity(hasPrompt = false) {
    if (Date.now() < suppressActivityUntil) {
      // Suppressed output cannot start a burst, but it still proves a running
      // burst has not gone quiet.
      if (inactivityTimer) restartInactivityTimer();
      return;
    }

    if (hasPrompt) wantsInput = true;
    chunkCount++;

    if (current !== 'active' && chunkCount >= 2) {
      current = 'active';
      onActivity('start');
    }

    restartInactivityTimer();
  }

  function handleBell() {
    clearInactivityTimer();
    chunkCount = 0;
    wantsInput = true;
    if (current !== 'waiting') {
      current = 'waiting';
      onActivity('waiting');
    }
  }

  function resetOnUserInput() {
    settleIdle();
  }

  // User viewed/focused the terminal in a browser — mirrors the web tracker's
  // acknowledge so the daemon-computed badge state clears once seen.
  function acknowledge() {
    settleIdle();
  }

  function getState() {
    return current;
  }

  // Short ignore window for a resize-triggered redraw, preserving current state
  // and any pending settle. Never shortens an active window — a reconnect
  // widens suppression past the resize it performs, and that shorter call must
  // not undo the longer one.
  function suppressOutput(ms: number) {
    suppressActivityUntil = Math.max(suppressActivityUntil, Date.now() + ms);
    chunkCount = 0;
  }

  function dispose() {
    clearInactivityTimer();
  }

  return {
    bumpActivity,
    handleBell,
    resetOnUserInput,
    acknowledge,
    getState,
    suppressOutput,
    dispose,
  };
}
