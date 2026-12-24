import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { SplitDirection, SplitPane } from "@t3tools/client-runtime/state/split-layout";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { GitBranchIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";

import { ComposerHandleContext } from "../../composerHandleContext";
import { useDiffPanelStore } from "../../diffPanelStore";
import { NarrowPaneContext } from "../../hooks/useRightPanelSheetLayout";
import { observeResize } from "../../lib/observeResize";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import { focusTerminalOnNavigation } from "../../lib/terminalFocus";
import { cn } from "../../lib/utils";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { RIGHT_PANEL_SHEET_MAX_WIDTH } from "../../rightPanelLayout";
import { onRightPanelOpenedByUser, useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentShellStatus } from "../../state/shell";
import { useTerminalUiStateStore } from "../../terminalUiStateStore";
import { useThreadPopout } from "../../threadPopoutStore";
import { isThreadRouteSnapshotAuthoritative } from "../../threadRoutes";
import ChatView from "../ChatView";
import { PoppedOutThreadState } from "../ThreadPopoutHost";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { useThreadModel } from "../useThreadModel";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { useThreadTerminalActions } from "../terminal/useThreadTerminalActions";
import { MiddleTruncate } from "../ui/middle-truncate";
import { toastManager } from "../ui/toast";
import { SplitPaneHeader, type WindowEdges } from "./SplitPaneHeader";
import { COMPOSER_EDITOR_SELECTOR } from "./splitPaneActions";
import { SplitPanePicker } from "./SplitPanePicker";
import { useSplitThreadStatus } from "./SplitThreadStatus";
import { usePaneThread } from "./usePaneThread";

const CONTROL_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "textarea",
  "select",
  "label",
  "summary",
  "audio",
  "video",
  "iframe",
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="separator"]',
  '[role="slider"]',
  '[role="switch"]',
  '[role="tab"]',
].join(",");

/**
 * Follows whether the user has moved on from a pane, for a slow link there that opens its panel
 * late: taking focus then would take the caret from where they type. Spread `ownInput` on the pane.
 */
function useMovedOn() {
  const router = useRouter();
  // Until used, the pane has no link of its own waiting, only one from before it lost focus.
  const state = useRef({ movedOn: true, beforeFocus: true });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the window's input and to the router, for input outside the pane
  useEffect(() => {
    const onInput = ({ target, type }: Event) => {
      // A native-style context menu is outside React, and opens only from what the user is in.
      if (target instanceof Element && target.closest("[data-context-menu]")) return;
      const { current } = state;
      if (type === "focusin") current.beforeFocus = current.movedOn;
      current.movedOn = true;
    };
    const inputs = ["pointerdown", "keydown", "click", "focusin"] as const;
    for (const input of inputs) document.addEventListener(input, onInput, true);
    const stopRoute = router.subscribe("onBeforeLoad", ({ pathChanged }) => {
      if (pathChanged) state.current.movedOn = true;
    });
    return () => {
      for (const input of inputs) document.removeEventListener(input, onInput, true);
      stopRoute();
    };
  }, [router]);
  // React runs these after the document's listener, also for the pane's own menus and dialogs,
  // whose events reach it through their portals.
  const onOwnInput = () => {
    state.current.movedOn = false;
  };
  return {
    readMovedOn: () => state.current.movedOn,
    ownInput: {
      onPointerDownCapture: onOwnInput,
      onKeyDownCapture: onOwnInput,
      onClickCapture: onOwnInput,
      // Code can move focus here too, so it does not show that the user is back.
      onFocusCapture: () => {
        state.current.movedOn = state.current.beforeFocus;
      },
    },
  };
}

type FocusThread = (threadRef: ScopedThreadRef, enterComposer?: boolean) => void;

export function SplitThreadPane({
  pane,
  number,
  edges,
  focused,
  zoomed,
  focusedView,
  focusedTitle,
  shownThreads,
  onFocusThread,
  onToggleZoom,
  onNewThreadShown,
  onPickThread,
  onSplit,
  onClose,
}: {
  readonly pane: SplitPane;
  readonly number: number;
  readonly edges: WindowEdges;
  readonly focused: boolean;
  readonly zoomed: boolean;
  /** The route's own view, which the focused pane shows; null while its thread loads. */
  readonly focusedView: ReactNode;
  /** The title of the route's thread, when it may be shown and `focusedView` does not show it. */
  readonly focusedTitle: string | null;
  readonly shownThreads: ReadonlyArray<ScopedThreadRef>;
  readonly onFocusThread: FocusThread;
  /** Null while the window has no room for the other panes. */
  readonly onToggleZoom: (() => void) | null;
  /** The draft of a new thread for this pane is on screen, alone until it is sent. */
  readonly onNewThreadShown: () => void;
  readonly onPickThread: (threadRef: ScopedThreadRef) => void;
  readonly onSplit: (direction: SplitDirection) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { threadRef } = pane;
  const { thread, gone } = usePaneThread(threadRef);
  const status = useSplitThreadStatus(thread);
  const poppedOut = useThreadPopout(threadRef) !== undefined;
  const title = thread?.title ?? (focused ? focusedTitle : null);
  const headerTitle = focused && !poppedOut ? focusedTitle : title;
  return (
    <section
      aria-label={title === null ? gt`Pane ${{ number }}` : gt`Pane ${{ number }}: ${{ title }}`}
      aria-current={focused || undefined}
      data-testid={`split-pane-${pane.id}`}
      className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
    >
      <SplitPaneHeader
        number={number}
        title={headerTitle}
        // The full chat already shows them, as it does its title.
        details={headerTitle === null || thread === null ? null : <PaneDetails thread={thread} />}
        status={status.label}
        focused={focused}
        zoomed={zoomed}
        edges={edges}
        onFocus={() => {
          if (threadRef !== null) onFocusThread(threadRef);
        }}
        onToggleZoom={threadRef === null || gone ? null : onToggleZoom}
        onSplit={onSplit}
        onClose={onClose}
      />
      {threadRef === null ? (
        <SplitPanePicker
          paneId={pane.id}
          shownThreads={shownThreads}
          onPick={onPickThread}
          onNewThreadShown={onNewThreadShown}
        />
      ) : poppedOut && thread !== null ? (
        <PoppedOutThreadState threadRef={threadRef} />
      ) : focused ? (
        <FocusedPaneBody>{focusedView ?? <PaneNotice gone={false} />}</FocusedPaneBody>
      ) : (
        <UnfocusedThreadPane
          key={threadKey(threadRef)}
          threadRef={threadRef}
          thread={thread}
          gone={gone}
          onFocusThread={onFocusThread}
        />
      )}
      {focused || status.needsUser ? (
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-0 z-50 ring-inset",
            status.needsUser ? "ring-2 ring-warning" : "ring-1 ring-primary/70",
          )}
        />
      ) : null}
    </section>
  );
}

/** The thread's branch and model, in panes with room for them beside the title. */
function PaneDetails({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const { modelLabel } = useThreadModel(thread);
  return (
    <span className="hidden min-w-0 max-w-1/2 shrink-0 items-center gap-2 text-xs text-muted-foreground @lg:flex">
      {thread.branch ? (
        <span className="flex min-w-0 items-center gap-1">
          <GitBranchIcon className="size-3 shrink-0" aria-hidden />
          <MiddleTruncate value={thread.branch} className="flex" />
        </span>
      ) : null}
      {modelLabel ? <span className="max-w-40 shrink-0 truncate">{modelLabel}</span> : null}
    </span>
  );
}

function PaneNotice({ gone }: { readonly gone: boolean }) {
  const gt = useGT();
  return (
    <p className="p-3 text-xs text-muted-foreground" role="status">
      {gone ? gt`This thread is no longer there.` : gt`Loading the thread…`}
    </p>
  );
}

/** Lays the full chat out for its pane instead of the window. */
function FocusedPaneBody({ children }: { readonly children: ReactNode }) {
  // The chat mounts once the width is known: its panel remounts when it changes sides.
  const [narrow, setNarrow] = useState<boolean | null>(null);
  const measure = (body: HTMLDivElement) => {
    setNarrow(body.getBoundingClientRect().width <= RIGHT_PANEL_SHEET_MAX_WIDTH);
    return observeResize(body, ([entry]) => {
      // Fullscreen stretches the pane, and moving the panel then would end the fullscreen.
      if (entry === undefined || body.ownerDocument.fullscreenElement) return;
      setNarrow(entry.contentRect.width <= RIGHT_PANEL_SHEET_MAX_WIDTH);
    });
  };
  return (
    <div
      ref={measure}
      // The pane's bar already clears the window's own controls, so the chat's header does not.
      // Layout containment keeps the chat's fixed title bar controls inside this box.
      className="flex min-h-0 flex-1 flex-col contain-layout [--workspace-controls-right:0.75rem] [--workspace-controls-top:0px] [--workspace-native-controls-inset:0px] [--workspace-titlebar-content-left:var(--workspace-gutter-start)] [--workspace-topbar-height:2.25rem]"
    >
      {narrow === null ? null : <NarrowPaneContext value={narrow}>{children}</NarrowPaneContext>}
    </div>
  );
}

function UnfocusedThreadPane({
  threadRef,
  thread,
  gone,
  onFocusThread,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly thread: EnvironmentThreadShell | null;
  readonly gone: boolean;
  readonly onFocusThread: FocusThread;
}) {
  const shell = useQuietThreadShell(threadRef);
  const shellStatus = useEnvironmentShellStatus(threadRef.environmentId);
  useOpenThreadFamily(threadRef, isThreadRouteSnapshotAuthoritative(shellStatus) && shell === null);
  return thread === null ? (
    <PaneNotice gone={gone} />
  ) : (
    <EmbeddedThread threadRef={threadRef} onFocusThread={onFocusThread} />
  );
}

function EmbeddedThread({
  threadRef,
  onFocusThread,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onFocusThread: FocusThread;
}) {
  const paneRef = useRef<HTMLDivElement>(null);
  const { readMovedOn, ownInput } = useMovedOn();
  const runShellCommand = useRunShellCommand(threadRef);
  const onPanelOpened = useEffectEvent(() => {
    const pane = paneRef.current;
    if (pane === null || readMovedOn()) return;
    onFocusThread(threadRef);
    // The panel on screen until then is the other pane's.
    requestWorkspaceFocus({ area: "panel", ready: () => !pane.isConnected });
  });
  const { environmentId, threadId } = threadRef;
  // Every link, chip and menu here opens the right panel through its store, and only the full chat draws it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the right panel store, whose callers do not know about panes
  useEffect(
    () => onRightPanelOpenedByUser({ environmentId, threadId }, () => onPanelOpened()),
    [environmentId, threadId],
  );
  // The diff panel and the terminal drawer belong to the full chat, which focusing mounts.
  const panel: SideChatParentPanel = {
    hostRef: threadRef,
    keepUnread: true,
    openToolDiff: (target) => {
      useDiffPanelStore.getState().selectToolCall(threadRef, target);
      useRightPanelStore.getState().open(threadRef, "diff");
    },
    runShellCommand: (command) => {
      onFocusThread(threadRef);
      // A maximized panel covers the terminal drawer the command runs in.
      useRightPanelStore.getState().setMaximized(threadRef, false);
      void runShellCommand(command);
    },
  };
  // Focusing replaces this chat, so it waits for the click: on pointer-down it would unmount the
  // control being pressed.
  const onClick = (event: MouseEvent<HTMLElement>) => {
    const { currentTarget, target } = event;
    // A menu or dialog opened here still bubbles its clicks through React.
    if (!(target instanceof Element) || !currentTarget.contains(target)) return;
    if (event.defaultPrevented) return;
    if (currentTarget.ownerDocument.getSelection()?.isCollapsed === false) return;
    const control = target.closest(CONTROL_SELECTOR);
    if (control === null) onFocusThread(threadRef);
    else if (control.matches(COMPOSER_EDITOR_SELECTOR)) onFocusThread(threadRef, true);
  };
  // Text has to go to the pane marked focused, however the caret got here. Swapping chats would
  // cut an IME composition short, so that waits for its end.
  const onInput = ({ nativeEvent, target }: FormEvent<HTMLElement>) => {
    if (nativeEvent instanceof InputEvent && nativeEvent.isComposing) return;
    if (target instanceof Element && target.matches(COMPOSER_EDITOR_SELECTOR)) {
      onFocusThread(threadRef, true);
    }
  };
  // The key that moved focus into the composer is released there. Focus that code moves is not
  // the user entering the pane.
  const onKeyUp = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Tab" && event.key !== "F6") return;
    if (event.target instanceof Element && event.target.matches(COMPOSER_EDITOR_SELECTOR)) {
      onFocusThread(threadRef, true);
    }
  };
  return (
    // The attribute is how the embedded chat knows the keyboard is meant for it.
    <div
      ref={paneRef}
      data-side-chat-pane
      data-unfocused-pane={scopedThreadKey(threadRef)}
      className="flex min-h-0 flex-1 flex-col contain-layout"
      {...ownInput}
      onClick={onClick}
      onInput={onInput}
      onCompositionEnd={onInput}
      onKeyUp={onKeyUp}
    >
      <BackgroundThreadContext value>
        <ComposerHandleContext value={null}>
          <ChatView
            environmentId={threadRef.environmentId}
            threadId={threadRef.threadId}
            routeKind="server"
            embedded={panel}
          />
        </ComposerHandleContext>
      </BackgroundThreadContext>
    </div>
  );
}

/** Runs a code block's command in a new terminal of the thread's own drawer. */
function useRunShellCommand(threadRef: ScopedThreadRef) {
  const gt = useGT();
  const messages = useMessages();
  const { launchTerminal, writeToTerminal } = useThreadTerminalActions(threadRef);
  return async (command: string) => {
    const reportFailure = (error?: unknown) =>
      toastManager.add({
        type: "error",
        title:
          thrownErrorMessage(error, messages) ??
          gt`Failed to run script "${{ name: gt`Chat code block` }}".`,
      });
    const launched = launchTerminal({
      place: (terminalId) => useTerminalUiStateStore.getState().newTerminal(threadRef, terminalId),
    });
    if (!launched) return;
    focusTerminalOnNavigation(threadRef, launched.terminalId);
    const opened = await launched.result;
    const result =
      opened._tag === "Failure"
        ? opened
        : await writeToTerminal(launched.terminalId, `${command}\r`, reportFailure);
    if (result?._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportFailure(squashAtomCommandFailure(result));
    }
  };
}
