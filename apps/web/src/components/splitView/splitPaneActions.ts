import {
  closePane,
  minimumSplitSize,
  paneAfterClose,
  singlePaneLayout,
  splitPane,
  type SplitDirection,
  type SplitPane,
} from "@t3tools/client-runtime/state/split-layout";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import type { useGT } from "gt-react";

import { onNavigationBlocked } from "../../lib/navigationBlockers";
import { isInSideChatPane } from "../../lib/sideChatPane";
import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  closeFocusedPaneAt,
  focusPickerOnMount,
  readSplitLayout,
  updateSplitLayout,
} from "../../splitViewStore";
import { environmentShell } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { buildThreadRouteParams, isThreadRoutePathname } from "../../threadRoutes";
import { toastManager } from "../ui/toast";

export const COMPOSER_EDITOR_SELECTOR = '[data-workspace-area="composer"] [contenteditable="true"]';

/**
 * Splits `paneId` (the focused pane by default) of the window showing `routeRef`, or says in a
 * toast why it can't. The new pane shows `threadRef`, or a focused picker without one. Returns the
 * new pane's id, or null when nothing changed.
 */
export function splitPaneOrExplain(input: {
  readonly routeRef: ScopedThreadRef;
  readonly direction: SplitDirection;
  readonly gt: ReturnType<typeof useGT>;
  readonly paneId?: string;
  readonly threadRef?: ScopedThreadRef;
}): string | null {
  const { routeRef, direction, gt, threadRef = null } = input;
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
  if (threadRef === null) focusPickerOnMount(newId);
  updateSplitLayout(routeRef, () => next);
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
}) {
  const { routeRef, router } = input;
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
  const cancel = () => {
    stopLoads();
    stopBlocked();
    callOffClose();
  };
  // Lasts until the route leaves `next`, by when the close has been applied or never will be.
  const stopLoads = router.subscribe("onBeforeLoad", ({ toLocation }) => {
    if (!isThreadRoutePathname(toLocation.pathname, next)) cancel();
  });
  // The navigation stays pending when a history blocker declines it.
  const stopBlocked = onNavigationBlocked(router.history, cancel);
  void router
    .navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(next) })
    .catch(cancel);
}

/** Closing a pane removes the button that was pressed, which leaves DOM focus nowhere. */
function focusComposerIfFocusIsLost() {
  requestAnimationFrame(() => {
    if (document.activeElement !== document.body) return;
    // Focusing the composer would raise a touch device's keyboard.
    const composer = window.matchMedia("(pointer: coarse)").matches
      ? undefined
      : [...document.querySelectorAll<HTMLElement>(COMPOSER_EDITOR_SELECTOR)].find(
          (editor) => !isInSideChatPane(editor),
        );
    const target =
      composer ??
      document.querySelector<HTMLElement>("[data-split-view-container] [aria-current] button");
    target?.focus();
  });
}
