import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { SplitPane } from "@t3tools/client-runtime/state/split-layout";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  useEffect,
  useEffectEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";

import { ComposerHandleContext } from "../../composerHandleContext";
import { useDiffPanelStore } from "../../diffPanelStore";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import { focusTerminalOnNavigation } from "../../lib/terminalFocus";
import { onRightPanelOpenedByUser, useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentShellHasSnapshot, useEnvironmentShellStatus } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { useTerminalUiStateStore } from "../../terminalUiStateStore";
import { textDirection } from "../../textDirection";
import { useThreadPopout } from "../../threadPopoutStore";
import { isThreadRouteSnapshotAuthoritative } from "../../threadRoutes";
import ChatView from "../ChatView";
import { PoppedOutThreadState } from "../ThreadPopoutHost";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { useThreadTerminalActions } from "../terminal/useThreadTerminalActions";
import { toastManager } from "../ui/toast";

const COMPOSER_EDITOR_SELECTOR = '[data-workspace-area="composer"] [contenteditable="true"]';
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

type FocusThread = (threadRef: ScopedThreadRef, enterComposer?: boolean) => void;

/** `focusedView` is the full chat for the focused pane, and null for every other pane. */
export function SplitThreadPane({
  pane,
  focusedView,
  onFocusThread,
}: {
  readonly pane: SplitPane;
  readonly focusedView: ReactNode;
  readonly onFocusThread: FocusThread;
}) {
  return (
    <div
      data-testid={`split-pane-${pane.id}`}
      // Layout containment keeps the chat's fixed title bar controls inside its own pane.
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background contain-layout"
    >
      {focusedView ??
        (pane.threadRef === null ? null : (
          <UnfocusedThreadPane
            key={threadKey(pane.threadRef)}
            threadRef={pane.threadRef}
            onFocusThread={onFocusThread}
          />
        ))}
    </div>
  );
}

function UnfocusedThreadPane({
  threadRef,
  onFocusThread,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onFocusThread: FocusThread;
}) {
  const gt = useGT();
  const shell = useQuietThreadShell(threadRef);
  const hidden = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom).has(
    threadKey(threadRef),
  );
  const snapshotLoaded = useEnvironmentShellHasSnapshot(threadRef.environmentId);
  const shellStatus = useEnvironmentShellStatus(threadRef.environmentId);
  const poppedOut = useThreadPopout(threadRef) !== undefined;
  useOpenThreadFamily(threadRef, isThreadRouteSnapshotAuthoritative(shellStatus) && shell === null);

  if (hidden || shell === null || shell.deletedAt !== null) {
    return (
      <p className="p-3 text-xs text-muted-foreground" role="status">
        {hidden || snapshotLoaded ? gt`This thread is no longer there.` : gt`Loading the thread…`}
      </p>
    );
  }
  if (poppedOut) return <PoppedOutThreadState threadRef={threadRef} />;
  return <EmbeddedThread threadRef={threadRef} title={shell.title} onFocusThread={onFocusThread} />;
}

function EmbeddedThread({
  threadRef,
  title,
  onFocusThread,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly title: string;
  readonly onFocusThread: FocusThread;
}) {
  const runShellCommand = useRunShellCommand(threadRef);
  const focusPane = useEffectEvent(() => onFocusThread(threadRef));
  const { environmentId, threadId } = threadRef;
  // Every link, chip and menu here opens the right panel through its store, and only the full chat draws it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the right panel store, whose callers do not know about panes
  useEffect(
    () => onRightPanelOpenedByUser({ environmentId, threadId }, () => focusPane()),
    [environmentId, threadId],
  );
  // The diff panel and the terminal drawer belong to the full chat, which focusing mounts.
  const panel: SideChatParentPanel = {
    hostRef: threadRef,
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
  // The key that moved focus into the composer is released there. Focus that code moves is not
  // the user entering the pane.
  const onKeyUp = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Tab" && event.key !== "F6") return;
    if (event.target instanceof Element && event.target.matches(COMPOSER_EDITOR_SELECTOR)) {
      onFocusThread(threadRef, true);
    }
  };
  return (
    <>
      <button
        type="button"
        className="flex h-9 shrink-0 items-center border-b border-border px-3 text-left text-xs font-medium"
        onClick={() => onFocusThread(threadRef)}
      >
        <span className="min-w-0 truncate" dir={textDirection(title)}>
          {title}
        </span>
      </button>
      {/* The attribute is how the embedded chat knows the keyboard is meant for it. */}
      <div
        data-side-chat-pane
        className="flex min-h-0 flex-1 flex-col"
        onClick={onClick}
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
    </>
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
