import {
  closePane,
  minimumSplitSize,
  paneAfterClose,
  singlePaneLayout,
  splitPane,
  splitPanes,
  type SplitDirection,
  type SplitLayout,
  type SplitPane,
} from "@t3tools/client-runtime/state/split-layout";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { SPLIT_VIEW_KEYBINDING_COMMANDS, type ScopedThreadRef } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import type { useGT } from "gt-react";

import { getCommandPaletteOpener } from "../../commandPaletteStore";
import { onNavigationBlocked } from "../../lib/navigationBlockers";
import { isInSideChatPane } from "../../lib/sideChatPane";
import { randomUUID } from "../../lib/utils";
import { focusComposerOnNavigation } from "../../lib/terminalFocus";
import { requestWorkspaceContentFocus, requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  closeFocusedPaneAt,
  isShownInSplit,
  readSplitLayout,
  updateSplitLayout,
  useSplitViewStore,
} from "../../splitViewStore";
import { environmentShell } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { buildThreadRouteParams, isThreadRoutePathname } from "../../threadRoutes";
import { toastManager } from "../ui/toast";

export const COMPOSER_EDITOR_SELECTOR = '[data-workspace-area="composer"] [contenteditable="true"]';

export type SplitViewCommand = (typeof SPLIT_VIEW_KEYBINDING_COMMANDS)[number];

/** In the order of the numbers the pane headers show. */
export const SPLIT_VIEW_FOCUS_COMMANDS = SPLIT_VIEW_KEYBINDING_COMMANDS.filter((command) =>
  command.startsWith("splitView.focus."),
);

/** The workspace area of an empty pane's thread picker. */
export const splitPickerArea = (paneId: string) => `split-picker:${paneId}`;

/** Runs a shortcut's or palette row's command in the window showing `routeRef`. */
export function runSplitViewCommand(
  command: SplitViewCommand,
  window: {
    readonly routeRef: ScopedThreadRef;
    readonly router: AnyRouter;
  },
  gt: ReturnType<typeof useGT>,
) {
  const layout = readSplitLayout(window.routeRef);
  switch (command) {
    case "splitView.splitRight":
    case "splitView.splitDown":
      splitPaneOrExplain(
        {
          ...window,
          direction: command === "splitView.splitRight" ? "row" : "column",
          paneId: currentPaneId(layout),
        },
        gt,
      );
      return;
    case "splitView.toggleZoom":
      if (splitPanes(layout).length > 1) toggleSplitZoom();
      return;
    case "splitView.closePane":
      if (splitPanes(layout).length > 1) {
        closePaneAndFollow({ ...window, paneId: currentPaneId(layout) });
      }
      return;
    default:
      focusSplitPane(layout, SPLIT_VIEW_FOCUS_COMMANDS.indexOf(command), window.router);
  }
}

/** Without room for the panes the focused one is alone already, and stays so. */
export function toggleSplitZoom() {
  const { tooSmall, zoomed } = useSplitViewStore.getState();
  if (!tooSmall) useSplitViewStore.setState({ zoomed: !zoomed });
}

/** The empty pane the user is in, which the route can't focus, or else the focused pane. */
function currentPaneId(layout: SplitLayout): string {
  const area = (getCommandPaletteOpener() ?? document.activeElement)?.closest<HTMLElement>(
    "[data-workspace-area]",
  )?.dataset.workspaceArea;
  return (
    splitPanes(layout).find((pane) => splitPickerArea(pane.id) === area)?.id ?? layout.focusedPaneId
  );
}

function focusSplitPane(layout: SplitLayout, index: number, router: AnyRouter) {
  const pane = splitPanes(layout)[index];
  if (pane === undefined) return;
  const { id, threadRef } = pane;
  if (threadRef === null) {
    // Without a picker on screen the request would wait for one.
    if (!useSplitViewStore.getState().tooSmall) {
      useSplitViewStore.setState({ zoomed: false });
      requestWorkspaceFocus({ area: splitPickerArea(id) });
    }
    return;
  }
  if (id === layout.focusedPaneId) {
    const composer = focusedPaneComposer();
    if (composer) composer.focus({ preventScroll: true });
    else requestWorkspaceContentFocus();
    return;
  }
  if (!canFocus(pane)) return;
  enterComposerOf(threadRef);
  void router.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(threadRef),
  });
}

/**
 * Puts the caret in the composer of the pane the caller is about to navigate to, to stay there.
 * Returns a way to withdraw that for the navigation, when it does not happen.
 */
function enterComposerOf(threadRef: ScopedThreadRef): () => void {
  const withdraw = focusComposerOnNavigation(threadRef);
  // Until the route arrives, keys would still go to the agent being left.
  document
    .querySelector<HTMLElement>(
      `[data-unfocused-pane="${CSS.escape(scopedThreadKey(threadRef))}"] ${COMPOSER_EDITOR_SELECTOR}`,
    )
    ?.focus({ preventScroll: true });
  return withdraw;
}

const focusedPaneComposer = () =>
  [...document.querySelectorAll<HTMLElement>(COMPOSER_EDITOR_SELECTOR)].find(
    (editor) => !isInSideChatPane(editor),
  );

/** Whether "Open in split" can show the thread: an archived or tag-hidden one gets no pane. */
export function canOpenInSplit(threadRef: ScopedThreadRef): boolean {
  const shell = appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(threadRef));
  return (
    shell !== null &&
    shell.archivedAt === null &&
    shell.deletedAt === null &&
    !appAtomRegistry.get(environmentThreadShells.hiddenThreadKeysAtom).has(threadKey(threadRef))
  );
}

/**
 * Gives the thread a pane to the right of the focused one, unless a pane has it already. Returns
 * whether a pane now has it, for the caller to go to the thread.
 */
export function openInSplit(
  input: {
    readonly routeRef: ScopedThreadRef;
    readonly threadRef: ScopedThreadRef;
  },
  gt: ReturnType<typeof useGT>,
): boolean {
  const { routeRef, threadRef } = input;
  if (!canOpenInSplit(threadRef)) return false;
  return (
    splitPanes(readSplitLayout(routeRef)).some(
      (pane) => pane.threadRef !== null && threadKey(pane.threadRef) === threadKey(threadRef),
    ) || splitPaneOrExplain({ ...input, direction: "row" }, gt) !== null
  );
}

/**
 * Splits `paneId` (the focused pane by default) of the window showing `routeRef`, or says in a
 * toast why it can't. The new pane shows `threadRef`, or a focused picker without one. Returns the
 * new pane's id, or null when nothing changed.
 */
export function splitPaneOrExplain(
  input: {
    readonly routeRef: ScopedThreadRef;
    readonly direction: SplitDirection;
    readonly paneId?: string;
    readonly threadRef?: ScopedThreadRef;
  },
  gt: ReturnType<typeof useGT>,
): string | null {
  const { routeRef, direction, threadRef = null } = input;
  const layout = readSplitLayout(routeRef);
  const newId = randomUUID();
  const next = splitPane(layout, input.paneId ?? layout.focusedPaneId, direction, threadRef, newId);
  if (next === null) {
    toastManager.add({
      type: "info",
      title: gt`Six panes is the limit. Close one to open another.`,
    });
    return null;
  }
  const room = document.querySelector("[data-split-view-container]")?.getBoundingClientRect();
  const minimum = minimumSplitSize(next.root);
  if (room && (room.width < minimum.width || room.height < minimum.height)) {
    toastManager.add({
      type: "info",
      title: gt`There isn't room for another pane. Make the window bigger or close a pane.`,
    });
    return null;
  }
  updateSplitLayout(routeRef, () => next);
  useSplitViewStore.setState({ zoomed: false });
  if (threadRef === null) requestWorkspaceFocus({ area: splitPickerArea(newId) });
  return newId;
}

/** Whether the route can show the pane's thread. It leaves for home when the thread is gone. */
function canFocus({ threadRef }: SplitPane): boolean {
  if (threadRef === null) return false;
  if (appAtomRegistry.get(environmentThreadShells.hiddenThreadKeysAtom).has(threadKey(threadRef))) {
    return false;
  }
  const shell = appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(threadRef));
  return shell === null
    ? !appAtomRegistry.get(environmentShell.hasSnapshotAtom(threadRef.environmentId))
    : shell.deletedAt === null;
}

/**
 * Closes `paneId` (the focused pane by default) of the window showing `routeRef`. Closing the
 * focused pane goes to the thread of the pane that takes its space, or of the nearest pane that
 * has one. Without one, this thread returns to the single view.
 */
export function closePaneAndFollow(input: {
  readonly routeRef: ScopedThreadRef;
  readonly router: AnyRouter;
  readonly paneId?: string;
  readonly replace?: boolean;
}) {
  const { routeRef, router, replace = false } = input;
  const layout = readSplitLayout(routeRef);
  const paneId = input.paneId ?? layout.focusedPaneId;
  if (paneId !== layout.focusedPaneId) {
    updateSplitLayout(routeRef, (current) => closePane(current, paneId));
    focusComposerIfFocusIsLost();
    return;
  }
  const next = paneAfterClose(layout, paneId, canFocus)?.threadRef ?? null;
  if (next === null) {
    updateSplitLayout(routeRef, () => singlePaneLayout(routeRef));
    focusComposerIfFocusIsLost();
    return;
  }
  const callOffClose = closeFocusedPaneAt(routeRef, next);
  const withdrawComposer = enterComposerOf(next);
  const cancel = () => {
    stopLoads();
    stopBlocked();
    callOffClose();
    withdrawComposer();
  };
  // Lasts until the route leaves `next`, by when the close has been applied or never will be.
  const stopLoads = router.subscribe("onBeforeLoad", ({ toLocation }) => {
    if (!isThreadRoutePathname(toLocation.pathname, next)) cancel();
  });
  // The navigation stays pending when a history blocker declines it.
  const stopBlocked = onNavigationBlocked(router.history, cancel);
  void router
    .navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(next), replace })
    .catch(cancel);
}

/**
 * After the thread at `routeRef` was archived or deleted, closes its pane and goes to another.
 * Returns false without a split, or when no other pane has a thread to go to.
 */
export function leavePaneOfRemovedThread(input: {
  readonly routeRef: ScopedThreadRef;
  readonly router: AnyRouter;
}): boolean {
  if (!isShownInSplit(input.routeRef)) return false;
  const layout = readSplitLayout(input.routeRef);
  if (paneAfterClose(layout, layout.focusedPaneId, canFocus) === null) return false;
  closePaneAndFollow({ ...input, replace: true });
  return true;
}

/** Closing a pane removes the button that was pressed, which leaves DOM focus nowhere. */
function focusComposerIfFocusIsLost() {
  requestAnimationFrame(() => {
    if (document.activeElement !== document.body) return;
    // Focusing the composer would raise a touch device's keyboard.
    const composer = window.matchMedia("(pointer: coarse)").matches
      ? undefined
      : focusedPaneComposer();
    const target =
      composer ??
      document.querySelector<HTMLElement>("[data-split-view-container] [aria-current] button");
    target?.focus();
  });
}
