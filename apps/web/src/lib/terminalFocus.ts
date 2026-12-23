import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";

export type TerminalFocusOwner = "drawer" | "right-panel";

/** `doc` is the window to ask about: each thread pop-out has its own focus. */
export function getTerminalFocusOwner(doc: Document = document): TerminalFocusOwner | null {
  const activeElement = doc.activeElement;
  if (!(activeElement instanceof HTMLElement)) return null;
  if (!activeElement.isConnected) return null;
  const owner = activeElement.closest<HTMLElement>("[data-terminal-owner]")?.dataset.terminalOwner;
  if (owner === "drawer" || owner === "right-panel") return owner;
  return null;
}

export function isTerminalFocused(doc: Document = document): boolean {
  return getTerminalFocusOwner(doc) !== null;
}

export function subscribeToTerminalFocusChanges(listener: () => void): () => void {
  window.addEventListener("focusin", listener, true);
  window.addEventListener("focusout", listener, true);
  return () => {
    window.removeEventListener("focusin", listener, true);
    window.removeEventListener("focusout", listener, true);
  };
}

interface TerminalFocusTarget {
  readonly threadRef: ScopedThreadRef;
  readonly terminalId: string;
  readonly element?: HTMLElement;
  /** Returns false when the target cannot take focus yet (hidden, or no operate grant). */
  readonly focus: () => boolean;
}

const focusTargets = new Set<TerminalFocusTarget>();
const lastThreadFocus = new Map<string, "composer" | { terminalId: string }>();
// One request at a time: the newest terminal the user asked for wins, so an
// older request never fires later and steals focus.
let pendingFocus: { readonly threadKey: string; readonly terminalId: string } | null = null;
// The thread ChatView currently shows, and the thread a navigating handler
// asked to focus a terminal in. The mark outlives `pendingFocus`: the new
// thread's viewports mount and consume the handler's request in the commit's
// layout phase, before ChatView's thread-enter effect runs.
let enteredThreadKey: string | null = null;
// Drawer visibility reruns reuse the root; a remounted chat must not inherit parked requests.
const lastEnteredThreadByRoot = new WeakMap<HTMLElement, string>();
let navigationRequestThreadKey: string | null = null;
let composerRequestThreadKey: string | null = null;
// The last thread entered with a handler's focus request, and how often the user had opened its
// panel by then. Unlike the marks above it outlives the entry, which its panel can mount after.
let requestedEntry: { readonly threadKey: string; readonly panelOpens: number } | null = null;
const panelOpensOf = (threadKey: string) =>
  useRightPanelStore.getState().openRevisionByThreadKey[threadKey] ?? 0;
const requestedEntryOf = (threadKey: string) => ({
  threadKey,
  panelOpens: panelOpensOf(threadKey),
});

/**
 * Whether a panel that opens over the thread's chat has to leave focus where a navigating handler
 * put it. Once the user opens the panel themselves, it takes focus as usual.
 */
export function panelLeavesEntryFocus(threadRef: ScopedThreadRef): boolean {
  const threadKey = scopedThreadKey(threadRef);
  return (
    requestedEntry?.threadKey === threadKey && requestedEntry.panelOpens === panelOpensOf(threadKey)
  );
}
const reentryTargets = new Set<{
  readonly threadKey: string;
  readonly doc: Document;
  readonly restore: () => void;
}>();

function isPending(threadKey: string, terminalId: string): boolean {
  return pendingFocus?.threadKey === threadKey && pendingFocus.terminalId === terminalId;
}

function focusMountedTarget(threadKey: string, terminalId: string): boolean {
  for (const target of focusTargets) {
    if (
      target.terminalId === terminalId &&
      scopedThreadKey(target.threadRef) === threadKey &&
      target.focus()
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Focuses a thread's terminal when its viewport can take focus, or once it can.
 * Opening, creating or switching to a terminal usually mounts or shows its
 * viewport after the handler returns, so the request waits for the viewport.
 */
export function focusTerminal(threadRef: ScopedThreadRef, terminalId: string): void {
  const threadKey = scopedThreadKey(threadRef);
  pendingFocus = focusMountedTarget(threadKey, terminalId) ? null : { threadKey, terminalId };
}

/**
 * Focuses the drawer terminal the store now marks active, after an open, close
 * or switch. A thread whose drawer ended up closed drops its waiting request.
 */
export function focusActiveDrawerTerminal(threadRef: ScopedThreadRef): void {
  const { terminalOpen, activeTerminalId } = selectThreadTerminalUiState(
    useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
    threadRef,
  );
  if (terminalOpen && activeTerminalId) focusTerminal(threadRef, activeTerminalId);
  else cancelTerminalFocus(threadRef);
}

/** Focuses the active terminal of the right panel when it shows a terminal surface. */
export function focusActivePanelTerminal(threadRef: ScopedThreadRef): void {
  const { isOpen, activeSurfaceId, surfaces } = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    threadRef,
  );
  const surface = isOpen ? surfaces.find((candidate) => candidate.id === activeSurfaceId) : null;
  if (surface?.kind === "terminal") focusTerminal(threadRef, surface.activeTerminalId);
}

/**
 * After a right panel surface closes, focuses the terminal surface the panel
 * fell back to. A terminal surface that was already active keeps its focus as is.
 */
export function focusPanelTerminalAfterClose(
  threadRef: ScopedThreadRef,
  previousActiveSurfaceId: string | null,
): void {
  const { activeSurfaceId } = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    threadRef,
  );
  if (activeSurfaceId !== previousActiveSurfaceId) focusActivePanelTerminal(threadRef);
}

/**
 * Focuses a terminal from a handler that may also navigate to its thread (a
 * sidebar terminal reveal). When it does, that thread's entry keeps this request
 * instead of focusing the drawer.
 */
export function focusTerminalOnNavigation(threadRef: ScopedThreadRef, terminalId: string): void {
  const threadKey = scopedThreadKey(threadRef);
  navigationRequestThreadKey = threadKey === enteredThreadKey ? null : threadKey;
  composerRequestThreadKey = null;
  requestedEntry = requestedEntryOf(threadKey);
  focusTerminal(threadRef, terminalId);
}

/**
 * Has the thread a handler is about to navigate to start in its composer, whatever had focus there.
 * Returns a way to withdraw the request, for a navigation that does not happen.
 */
export function focusComposerOnNavigation(threadRef: ScopedThreadRef): () => void {
  const threadKey = scopedThreadKey(threadRef);
  const request = requestedEntryOf(threadKey);
  composerRequestThreadKey = threadKey;
  requestedEntry = request;
  navigationRequestThreadKey = null;
  pendingFocus = null;
  return () => {
    if (requestedEntry !== request) return;
    composerRequestThreadKey = null;
    requestedEntry = null;
  };
}

/** Restores composer or terminal focus; what a navigating handler asked for takes precedence. */
export function restoreFocusOnThreadEnter(
  threadRef: ScopedThreadRef,
  content: {
    readonly root: HTMLElement;
    /** `requested` when a handler asked for the composer, not when entry falls back to it. */
    readonly focusComposer: (requested: boolean) => void;
  },
): () => void {
  const threadKey = scopedThreadKey(threadRef);
  const composerRequested = composerRequestThreadKey === threadKey;
  composerRequestThreadKey = null;
  if (requestedEntry?.threadKey !== threadKey) requestedEntry = null;
  const requestedByHandler =
    navigationRequestThreadKey === threadKey ||
    (lastEnteredThreadByRoot.get(content.root) === threadKey &&
      pendingFocus?.threadKey === threadKey);
  if (!requestedByHandler) pendingFocus = null;
  lastEnteredThreadByRoot.set(content.root, threadKey);
  navigationRequestThreadKey = null;
  enteredThreadKey = threadKey;
  const isTerminalElement = (element: Element) =>
    element.closest("[data-terminal-owner]") !== null ||
    Array.from(focusTargets).some((target) => target.element?.contains(element));
  const remember = () => {
    const element = content.root.ownerDocument.activeElement;
    if (!element) return;
    const terminal = Array.from(focusTargets).find((target) => target.element?.contains(element));
    if (terminal) {
      if (scopedThreadKey(terminal.threadRef) === threadKey)
        lastThreadFocus.set(threadKey, { terminalId: terminal.terminalId });
    } else if (
      content.root.contains(element) &&
      element.closest('[data-workspace-area="composer"]')
    ) {
      lastThreadFocus.set(threadKey, "composer");
    }
  };
  const onFocusIn = () => {
    remember();
    if (pendingFocus?.threadKey !== threadKey) return;
    const element = content.root.ownerDocument.activeElement;
    if (
      element &&
      content.root.contains(element) &&
      element.closest('[data-workspace-area="composer"]')
    ) {
      pendingFocus = null;
    }
  };
  const onPointerDown = (event: Event) => {
    if (pendingFocus?.threadKey !== threadKey) return;
    if (typeof Element === "undefined" || !(event.target instanceof Element)) return;
    if (!isTerminalElement(event.target)) pendingFocus = null;
  };
  const onKeyDown = (event: Event) => {
    if (pendingFocus?.threadKey !== threadKey) return;
    if (typeof Element === "undefined" || !(event.target instanceof Element)) return;
    const key = "key" in event && typeof event.key === "string" ? event.key : "";
    if (key === "Shift" || key === "Control" || key === "Alt" || key === "Meta") return;
    if (
      (key === "Tab" && !isTerminalElement(event.target)) ||
      (content.root.contains(event.target) &&
        event.target.closest('[data-workspace-area="composer"]'))
    ) {
      pendingFocus = null;
    }
  };
  content.root.ownerDocument.addEventListener("focusin", onFocusIn);
  content.root.ownerDocument.addEventListener("pointerdown", onPointerDown, true);
  content.root.ownerDocument.addEventListener("keydown", onKeyDown, true);
  const restore = () => {
    const previous = lastThreadFocus.get(threadKey);
    const drawer = selectThreadTerminalUiState(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
      threadRef,
    );
    const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);
    const panelTerminal = panel.isOpen
      ? panel.surfaces.find((surface) => surface.id === panel.activeSurfaceId)
      : null;
    if (previous === "composer") {
      content.focusComposer(false);
    } else if (
      previous &&
      ((drawer.terminalOpen &&
        drawer.terminalGroups
          .find((group) => group.id === drawer.activeTerminalGroupId)
          ?.terminalIds.includes(previous.terminalId)) ||
        (panelTerminal?.kind === "terminal" &&
          panelTerminal.terminalIds.includes(previous.terminalId)))
    ) {
      focusTerminal(threadRef, previous.terminalId);
    } else if (drawer.terminalOpen && drawer.activeTerminalId) {
      focusTerminal(threadRef, drawer.activeTerminalId);
    } else content.focusComposer(false);
  };
  if (composerRequested) {
    lastThreadFocus.set(threadKey, "composer");
    content.focusComposer(true);
  } else if (requestedByHandler) remember();
  else restore();
  const reentry = { threadKey, doc: content.root.ownerDocument, restore };
  reentryTargets.add(reentry);
  return () => {
    reentryTargets.delete(reentry);
    content.root.ownerDocument.removeEventListener("focusin", onFocusIn);
    content.root.ownerDocument.removeEventListener("pointerdown", onPointerDown, true);
    content.root.ownerDocument.removeEventListener("keydown", onKeyDown, true);
    // A handler navigating elsewhere marks its target before this cleanup runs.
    if (enteredThreadKey === threadKey) enteredThreadKey = null;
  };
}

/**
 * Navigating to the thread a window already shows changes no route state, so
 * thread entry never reruns; this restores its focus as entry would have.
 */
export function restoreFocusOnThreadReenter(threadRef: ScopedThreadRef, doc: Document): void {
  const threadKey = scopedThreadKey(threadRef);
  for (const target of reentryTargets) {
    if (target.threadKey !== threadKey || target.doc !== doc) continue;
    cancelTerminalFocus(threadRef);
    target.restore();
  }
}

function cancelTerminalFocus(threadRef: ScopedThreadRef): void {
  if (pendingFocus?.threadKey === scopedThreadKey(threadRef)) pendingFocus = null;
}

/**
 * Retries a waiting request once a mounted viewport can take it: when it is
 * shown (a viewport kept mounted while hidden has `display: none`) or when the
 * operate grant arrives. Neither ever invents a request.
 */
export function consumePendingTerminalFocus(threadRef: ScopedThreadRef, terminalId: string): void {
  const threadKey = scopedThreadKey(threadRef);
  if (isPending(threadKey, terminalId) && focusMountedTarget(threadKey, terminalId)) {
    pendingFocus = null;
  }
}

export function registerTerminalFocusTarget(target: TerminalFocusTarget): () => void {
  focusTargets.add(target);
  if (isPending(scopedThreadKey(target.threadRef), target.terminalId) && target.focus()) {
    pendingFocus = null;
  }
  return () => {
    focusTargets.delete(target);
  };
}

/**
 * A viewport's `focus` for its target. Focus lands on the mount until the
 * surface exists, and the surface takes it over from there.
 */
export function focusTerminalViewport(input: {
  readonly mount: HTMLElement;
  readonly surface: { focus(): void } | null;
  readonly canOperate: boolean;
  readonly visible: boolean;
}): boolean {
  // A hidden drawer is clipped, not display:none: the mount would take focus
  // while the surface refuses it, and the request would be spent on a wrapper
  // that ignores typing.
  if (!input.canOperate || !input.visible) return false;
  input.mount.focus({ preventScroll: true });
  input.surface?.focus();
  return input.mount.contains(input.mount.ownerDocument.activeElement);
}
