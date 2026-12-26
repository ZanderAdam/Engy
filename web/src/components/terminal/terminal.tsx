"use client";

import { useEffect, useRef, useCallback, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import type { ITheme } from "@xterm/xterm";
import type { TerminalPingCmd, TerminalTitleMsg } from "@engy/common";
import type { DockviewPanelApi } from "dockview";
import { DARK_XTERM_THEME } from "@/hooks/use-xterm-theme";
import { RiArrowDownSLine, RiPencilLine } from "@remixicon/react";
import type { TerminalTab } from "./types";
import { createTerminalActivityParser } from "./parse-terminal-activity";
import { ReconnectingSocket } from "./reconnecting-socket";
import { MobileTerminalControls } from "./mobile-terminal-controls";
import { MobileComposer } from "./mobile-composer";
import { stripControlChars, toBracketedPaste } from "./bracketed-paste";
import { useTerminalImageUpload } from "./use-terminal-image-upload";
import { canFitPane, shouldSendResize } from "./terminal-resize";
import { applyReconnectSnapshot } from "./terminal-snapshot";
import { attachTouchScroll, scrollTerminalLines } from "./touch-scroll";
import { altArrowSequence } from "./alt-arrow-keys";
import { isMacPlatform } from "@/lib/shortcuts/match";
import { useIsMobile } from "@/hooks/use-mobile";
import { useOptionalVoice } from "@/components/voice/voice-context";
import { tokenSubprotocols } from "@/lib/client-auth";

export interface TerminalActions {
  /** False when the data did not reach an open socket. */
  write: (data: string) => boolean;
  kill: () => void;
  focus: () => boolean;
}

interface TerminalProps {
  tab: TerminalTab;
  xtermTheme?: ITheme;
  onStatusChange: (sessionId: string, status: TerminalTab['status']) => void;
  onReady?: (sessionId: string, actions: TerminalActions | null) => void;
  onOscTitle?: (sessionId: string, title: string) => void;
  panelApi?: DockviewPanelApi;
}

function getWsBase(): string {
  if (typeof window === 'undefined') return '';
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}`;
}

function buildWsUrl(tab: TerminalTab, restore: boolean): string {
  const base = getWsBase();
  const { sessionId, scope } = tab;
  const params = new URLSearchParams({
    sessionId,
    workingDir: scope.workingDir,
    scopeType: scope.scopeType,
    scopeLabel: scope.scopeLabel,
    groupKey: scope.groupKey,
    cols: '80',
    rows: '24',
  });
  if (scope.command) params.set('command', scope.command);
  if (scope.agentType) params.set('agentType', scope.agentType);
  if (scope.workspaceSlug) params.set('workspaceSlug', scope.workspaceSlug);
  if (scope.projectId != null) params.set('projectId', String(scope.projectId));
  if (scope.projectSlug) params.set('projectSlug', scope.projectSlug);
  if (scope.worktreeBranch) params.set('worktreeBranch', scope.worktreeBranch);
  if (scope.containerMode) params.set('containerMode', scope.containerMode);
  if (scope.taskId != null) params.set('taskId', String(scope.taskId));
  if (scope.linkTaskIds?.length) params.set('taskIds', scope.linkTaskIds.join(','));
  if (scope.resumedFrom) params.set('resumedFrom', scope.resumedFrom);
  if (scope.runOnce) params.set('runOnce', '1');
  if (restore) params.set('restore', '1');
  return `${base}/ws/terminal?${params.toString()}`;
}

export function TerminalInstance({ tab, xtermTheme, onStatusChange, onReady, onOscTitle, panelApi }: TerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<XTerm | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const socketRef = useRef<ReconnectingSocket | null>(null);
  const lastSentColsRef = useRef(0);
  const lastSentRowsRef = useRef(0);
  const [showScrollButton, setShowScrollButton] = useState(false);
  const [composing, setComposing] = useState(false);
  const sessionId = tab.sessionId;
  const isMobile = useIsMobile();
  const voice = useOptionalVoice();

  const sendKey = useCallback(
    (data: string) => {
      socketRef.current?.send(JSON.stringify({ t: 'i', sessionId, d: data }));
    },
    [sessionId],
  );

  const submitComposed = useCallback(
    (text: string) => {
      setComposing(false);
      sendKey(toBracketedPaste(text));
      // Submit as its own frame, so the program has processed the paste before
      // the Enter lands — the same ordering `useSendToTerminal` relies on.
      setTimeout(() => sendKey('\r'), 50);
    },
    [sendKey],
  );

  const pasteUploadedPath = useCallback(
    (path: string) => sendKey(toBracketedPaste(path)),
    [sendKey],
  );
  const imageUpload = useTerminalImageUpload(sessionId, pasteUploadedPath);

  const handleScrollToBottom = useCallback(() => {
    xtermRef.current?.scrollToBottom();
    setShowScrollButton(false);
  }, []);

  const fitAndSyncResize = useCallback(() => {
    const container = containerRef.current;
    const fitAddon = fitAddonRef.current;
    const term = xtermRef.current;
    const socket = socketRef.current;
    if (!container || !fitAddon || !term) return;

    // The single place this pane is ever fitted — every other path routes here
    // so the hidden-pane guard cannot be bypassed (see canFitPane).
    if (!canFitPane(container.offsetWidth, container.offsetHeight)) return;

    fitAddon.fit();

    // Only send resize to server when dimensions actually changed
    if (!shouldSendResize(term.cols, term.rows, lastSentColsRef.current, lastSentRowsRef.current)) return;

    // Record the size only once it's actually on the wire. ReconnectingSocket
    // drops sends while the socket isn't OPEN (e.g. mid-reconnect/remount), so
    // updating the guard before a dropped send would leave term.cols === lastSent
    // — a later focus/resize would then see "no change" and never re-sync the
    // PTY, leaving it stuck until a collapse/expand changed the row count.
    if (socket?.readyState !== WebSocket.OPEN) return;
    lastSentColsRef.current = term.cols;
    lastSentRowsRef.current = term.rows;
    socket.send(JSON.stringify({ t: 'resize', sessionId, cols: term.cols, rows: term.rows }));
  }, [sessionId]);

  // The PTY has one size but any number of attached browsers, so a resize from
  // another device silently invalidates the guard above: our own dimensions have
  // not changed, yet the PTY is no longer at them — a session left sized for a
  // phone stays that way on the laptop that takes it over. Whenever this pane
  // becomes the one being looked at, drop the guard so its size is re-asserted
  // instead of assumed. The daemon ignores a resize to the size it already has,
  // so re-asserting costs nothing when the pane was the last to set it.
  const reassertSize = useCallback(() => {
    lastSentColsRef.current = 0;
    lastSentRowsRef.current = 0;
    fitAndSyncResize();
  }, [fitAndSyncResize]);

  useEffect(() => {
    if (!containerRef.current) return;

    let isCleanedUp = false;

    const term = new XTerm({
      cursorBlink: true,
      convertEol: true,
      scrollback: 10000,
      fontFamily: "'JetBrains Mono', 'SFMono-Regular', Menlo, Consolas, 'Liberation Mono', monospace",
      fontSize: 13,
      theme: xtermTheme ?? DARK_XTERM_THEME,
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(new WebLinksAddon());

    term.open(containerRef.current);
    // xterm measures its cell size on open, so the first fit waits a tick for
    // that measurement. A pane that is still hidden then stays at its default
    // size until the ResizeObserver below reports a real box.
    const fitTimer = setTimeout(() => { if (!isCleanedUp) fitAndSyncResize(); }, 50);

    // xterm only sets autocorrect/autocapitalize/spellcheck on its hidden input.
    // Chrome for Android ignores those (crbug.com/901839), so the virtual keyboard
    // still runs predictive text over a terminal — composing words ahead of the
    // cursor and corrupting backspace. `inputmode` is the one lever Android does
    // honour: it maps to an input type the keyboard treats as suggestion-free,
    // while keeping a normal layout (space bar included) on both iOS and Android.
    term.textarea?.setAttribute('autocomplete', 'off');
    term.textarea?.setAttribute('inputmode', 'email');

    xtermRef.current = term;
    fitAddonRef.current = fitAddon;
    setShowScrollButton(false);

    // OSC titles are parsed from raw WebSocket data, which works even when the
    // terminal tab is hidden (display:none), unlike xterm's onTitleChange which
    // defers processing. One stateful parser instance per session so OSC
    // sequences split across WS chunks are reassembled.
    const activityParser = createTerminalActivityParser();
    let lastTitle = '';

    const handleTitleChange = (title: string) => {
      if (title === lastTitle) return;
      lastTitle = title;
      onOscTitle?.(sessionId, title);
      // Server keeps the last title as the session's resume summary; the
      // message terminates there (never relayed to the daemon).
      socketRef.current?.send(
        JSON.stringify({ t: 'title', sessionId, title } satisfies TerminalTitleMsg),
      );
    };

    // xterm's BufferService.isUserScrolling is the single source of truth for
    // auto-follow: scrolling into the scrollback sets it, reaching the bottom
    // clears it, and output follows the bottom only while it is clear. Mirroring
    // that with our own "pinned" flag is what used to snap the view back — the
    // mirror could disagree with xterm and every write then forced a
    // scrollToBottom(), which also reset isUserScrolling. So we only read the
    // buffer here, to decide whether the "Bottom" button is needed.
    const scrollSub = term.onScroll(() => {
      const buf = term.buffer.active;
      setShowScrollButton(buf.viewportY < buf.baseY);
    });

    const container = containerRef.current;

    // Nudge one line on an upward wheel from the bottom so small trackpad deltas
    // escape the auto-follow zone: while following, each write resets the
    // viewport, so sub-line deltas never accumulate into a scroll of their own.
    // The nudge sets isUserScrolling, which durably stops output from following.
    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY >= 0) return;
      const buf = term.buffer.active;
      if (buf.baseY > 0 && buf.viewportY >= buf.baseY) term.scrollLines(-1);
    };
    container.addEventListener('wheel', handleWheel, { passive: true });

    // Touch scrolling is driven here, and xterm's own touch handlers never see
    // the gesture (touch-scroll.ts says why). Native scrolling can't do it: only
    // `.xterm-viewport` scrolls, and `.xterm-screen` overlays it, so a drag
    // lands on the viewport only in the margins beyond the last row/column.
    const detachTouchScroll = attachTouchScroll(container, {
      rows: () => term.rows,
      scrollLines: (lines, point) => scrollTerminalLines(term, lines, point),
    });
    // focusin bubbles from xterm's textarea (unlike focus), so any click/keyboard
    // focus re-syncs PTY size when the viewport changed while the panel was hidden,
    // and acks the session so the server clears a done/waiting indicator.
    const handleFocusIn = () => {
      reassertSize();
      socketRef.current?.send(JSON.stringify({ t: 'ack', sessionId }));
    };
    container.addEventListener('focusin', handleFocusIn);

    // Coming back to a tab left open on another device is the case no local
    // event covers: nothing here moved, so neither the observer nor the panel
    // fires, yet the PTY may have been resized by whichever device was used in
    // between. A visible document with a laid-out pane re-asserts its size.
    const handleDocumentVisible = () => {
      if (document.visibilityState === 'visible') reassertSize();
    };
    document.addEventListener('visibilitychange', handleDocumentVisible);

    const actions: TerminalActions = {
      write: (data) =>
        socketRef.current?.send(JSON.stringify({ t: 'i', sessionId, d: data })) ?? false,
      kill: () => socketRef.current?.send(JSON.stringify({ t: 'kill', sessionId })),
      focus: () => {
        term.focus();
        return term.textarea === document.activeElement;
      },
    };

    let restoreOnConnect = tab.restore === true;
    const socket = new ReconnectingSocket({
      urlFactory: () => buildWsUrl(tab, restoreOnConnect),
      protocolsFactory: () => tokenSubprotocols(),
      // Wake recovery probes the server instead of blindly force-reconnecting —
      // a healthy socket answers with pong (handled below) and keeps its state.
      sendProbe: (ws) =>
        ws.send(JSON.stringify({ t: 'ping', sessionId } satisfies TerminalPingCmd)),
      callbacks: {
        onOpen: () => {
          console.log(`[terminal-ui] WS open for session ${sessionId}`);
          restoreOnConnect = false;
          onStatusChange(sessionId, 'active');
          // Every (re)connect re-asserts real, post-fit dimensions. The PTY may
          // have (re)spawned at the URL default (80x24), and the last-sent refs
          // persist across socket reconnects — without the reset a matching
          // guard could suppress the resize and leave the PTY stuck at the stale
          // size.
          reassertSize();
        },
        onMessage: (event) => {
          let msg: {
            t: string;
            d?: string;
            snapshot?: string;
            cols?: number;
            rows?: number;
            title?: string;
            exitCode?: number;
            parked?: boolean;
          };
          try {
            msg = JSON.parse(event.data as string) as typeof msg;
          } catch {
            return;
          }

          if (msg.t === 'o' && msg.d) {
            for (const title of activityParser.parse(msg.d).titles) handleTitleChange(title);

            // xterm natively preserves the viewport while the user is scrolled
            // up (its BufferService.isUserScrolling flag, set whenever we or the
            // wheel/touch handlers scroll into the scrollback) and follows the
            // bottom otherwise. Writing plainly leans on that.
            term.write(msg.d);
          } else if (msg.t === 'reconnected' && typeof msg.snapshot === 'string') {
            console.log(
              `[terminal-ui] Reconnected session ${sessionId}, snapshot: ${msg.snapshot.length} chars at ${msg.cols}x${msg.rows}`,
            );
            applyReconnectSnapshot(
              term,
              { snapshot: msg.snapshot, cols: msg.cols, rows: msg.rows },
              reassertSize,
            );
            setShowScrollButton(false);
          } else if (msg.t === 'pong') {
            socket.confirmAlive();
          } else if (msg.t === 'title' && msg.title) {
            // Server-pushed after a resync: snapshots carry no OSC title. Track
            // it as lastTitle (not via handleTitleChange) — echoing it back to
            // the server would be wrong here.
            lastTitle = msg.title;
            onOscTitle?.(sessionId, msg.title);
          } else if (msg.t === 'exit') {
            const code = msg.exitCode ?? 0;
            console.log(`[terminal-ui] Exit for session ${sessionId}: code=${code}`);
            socket.markFinal();
            if (msg.parked) {
              onStatusChange(sessionId, 'dormant');
              return;
            }
            onStatusChange(sessionId, 'exited');
            const label =
              code === -1
                ? 'Session expired (disconnected too long)'
                : code === 0
                  ? 'Process exited'
                  : `Process exited with code ${code}`;
            term.write(`\r\n\x1b[2m[${label}]\x1b[0m\r\n`);
          } else if (msg.t === 'error') {
            console.error(`[terminal-ui] Error for session ${sessionId}: no daemon`);
            socket.markFinal();
            onStatusChange(sessionId, 'error');
            term.write('\r\n\x1b[31m[Error: no daemon connected]\x1b[0m\r\n');
          }
        },
        onClose: (event) => {
          console.log(`[terminal-ui] WS closed for session ${sessionId}: code=${event.code} reason=${event.reason}`);
        },
        onError: (event) => {
          if (isCleanedUp) return;
          console.error(`[terminal-ui] WS error for session ${sessionId}: readyState=${socket.readyState}`, event);
        },
      },
    });
    socketRef.current = socket;
    onReady?.(sessionId, actions);

    const sendKeyInput = (event: KeyboardEvent, data: string) => {
      if (event.type === 'keydown') actions.write(data);
    };

    const mac = isMacPlatform();
    term.attachCustomKeyEventHandler((event: KeyboardEvent) => {
      if (event.key === 'Enter' && event.shiftKey) {
        sendKeyInput(event, '\\\r');
        return false;
      }
      const altArrow = altArrowSequence(event, mac);
      if (altArrow) {
        // Returning false skips xterm's own cancel, and Alt+Left/Right is the
        // browser's Back/Forward off macOS.
        event.preventDefault();
        event.stopPropagation();
        sendKeyInput(event, altArrow);
        return false;
      }
      return true;
    });

    term.onData((data) => {
      socket.send(JSON.stringify({ t: 'i', sessionId, d: data }));
    });

    // xterm brackets a paste but keeps ESC, so copied text holding `\x1b[201~`
    // would end the paste and run the rest as keystrokes.
    const handlePaste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData('text/plain');
      if (!text) return;
      const clean = stripControlChars(text);
      if (clean === text) return;
      event.preventDefault();
      event.stopPropagation();
      term.paste(clean);
    };
    container.addEventListener('paste', handlePaste, true);

    const resizeObserver = new ResizeObserver(fitAndSyncResize);
    resizeObserver.observe(containerRef.current);

    return () => {
      isCleanedUp = true;
      clearTimeout(fitTimer);
      scrollSub.dispose();
      container.removeEventListener('wheel', handleWheel);
      detachTouchScroll();
      container.removeEventListener('focusin', handleFocusIn);
      container.removeEventListener('paste', handlePaste, true);
      document.removeEventListener('visibilitychange', handleDocumentVisible);
      resizeObserver.disconnect();
      onReady?.(sessionId, null);
      socket.close();
      term.dispose();
      xtermRef.current = null;
      fitAddonRef.current = null;
      socketRef.current = null;
    };
    // Intentionally only depends on sessionId and the two size callbacks — do NOT
    // add tab or scope, to avoid reconnecting when props change. sessionId is
    // stable per tab lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, fitAndSyncResize, reassertSize]);

  useEffect(() => {
    if (xtermRef.current && xtermTheme) {
      xtermRef.current.options.theme = xtermTheme;
    }
  }, [xtermTheme]);

  // Repaint and re-assert size when the dockview panel becomes visible (tab
  // switch). xterm's renderer pauses while display:none → need refresh() to
  // repaint. The pane may also have been hidden while another device resized the
  // PTY, so the size is re-asserted rather than compared against what this pane
  // last sent.
  useEffect(() => {
    if (!panelApi) return;
    const disposable = panelApi.onDidVisibilityChange((e) => {
      if (e.isVisible) {
        requestAnimationFrame(() => {
          const term = xtermRef.current;
          if (term) term.refresh(0, term.rows - 1);
          reassertSize();
        });
      }
    });
    return () => disposable.dispose();
  }, [panelApi, reassertSize]);

  return (
    <div className="flex size-full">
      <div className="relative flex-1 min-w-0">
        {/* Panning is ours — a browser-claimed pan cancels the pointer stream
            mid-drag — but two-finger zoom stays with the browser. */}
        <div ref={containerRef} className="size-full touch-pinch-zoom" />
        {isMobile && !composing && (
          <button
            type="button"
            aria-label="Compose message"
            onClick={() => setComposing(true)}
            className="absolute bottom-3 right-3 z-10 flex size-12 items-center justify-center rounded-full bg-zinc-700/90 text-zinc-100 shadow-lg backdrop-blur-sm active:bg-zinc-600"
          >
            <RiPencilLine className="size-5" aria-hidden />
          </button>
        )}
        {isMobile && composing && (
          <MobileComposer onCancel={() => setComposing(false)} onSubmit={submitComposed} />
        )}
        {showScrollButton && (
          <button
            onClick={handleScrollToBottom}
            className="absolute bottom-2 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full bg-zinc-700/80 px-3 py-1 text-xs text-zinc-300 shadow-lg backdrop-blur-sm transition-opacity hover:bg-zinc-600/80"
            aria-label="Scroll to bottom"
          >
            <RiArrowDownSLine className="size-3.5" />
            Bottom
          </button>
        )}
      </div>
      {isMobile && (
        <MobileTerminalControls
          onKey={sendKey}
          composing={composing}
          onMic={voice ? voice.toggle : undefined}
          micListening={voice?.phase === 'listening'}
          onImagePicked={imageUpload.upload}
          imageUploading={imageUpload.uploading}
        />
      )}
    </div>
  );
}
