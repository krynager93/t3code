import {
  closePane,
  focusPane,
  reconcileSplitLayout,
  singlePaneLayout,
  SplitLayoutSchema,
  splitPanes,
  type SplitLayout,
} from "@t3tools/client-runtime/state/split-layout";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { use, useEffect } from "react";
import { create } from "zustand";

import { BackgroundThreadContext } from "./components/chat/backgroundThread";

export const SPLIT_LAYOUT_STORAGE_KEY = "t3code:split-layout:v1";

const SplitLayoutJson = Schema.fromJsonString(SplitLayoutSchema);
const decodeSplitLayout = Schema.decodeUnknownOption(SplitLayoutJson);
const encodeSplitLayout = Schema.encodeSync(SplitLayoutJson);

/** This window's layout, or for a new window a copy of the last one any window stored. */
export function readStoredSplitLayout(): SplitLayout | null {
  try {
    let stored = sessionStorage.getItem(SPLIT_LAYOUT_STORAGE_KEY);
    if (stored === null) {
      stored = localStorage.getItem(SPLIT_LAYOUT_STORAGE_KEY);
      if (stored !== null) sessionStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, stored);
    }
    return Option.getOrNull(decodeSplitLayout(stored));
  } catch {
    return null;
  }
}

interface SplitViewState {
  readonly layout: SplitLayout | null;
  /**
   * The focused pane, once the user closed it. It goes when the route reaches `target`: without
   * it, the route's thread would have no pane and would take over the one left focused.
   */
  readonly closing: { readonly paneId: string; readonly target: ScopedThreadRef } | null;
  /** The window is too small for the panes, so an open split draws only the focused one. */
  readonly tooSmall: boolean;
  /** The user gave the focused pane the whole split. */
  readonly zoomed: boolean;
}

/**
 * Per window on purpose: windows on different threads each reconcile the layout to their own
 * route, so sharing it through `storage` events would make them overwrite each other forever.
 */
export const useSplitViewStore = create<SplitViewState>(() => ({
  layout: readStoredSplitLayout(),
  closing: null,
  tooSmall: false,
  zoomed: false,
}));

export const selectSplitViewOpen = (state: SplitViewState): boolean =>
  state.layout !== null && splitPanes(state.layout).length > 1;

/** The split draws its focused pane alone, with the others as chips above it. */
const selectOnlyFocusedDrawn = (state: SplitViewState): boolean => state.tooSmall || state.zoomed;

const layoutHasThread = (layout: SplitLayout, threadRef: ScopedThreadRef | null) =>
  threadRef !== null &&
  splitPanes(layout).some(
    (pane) => pane.threadRef !== null && threadKey(pane.threadRef) === threadKey(threadRef),
  );

/**
 * Whether a split shows `threadRef`. The layout outlives the split on screen: a draft, or a page
 * without a thread, shows none.
 */
export function isShownInSplit(threadRef: ScopedThreadRef | null): boolean {
  const state = useSplitViewStore.getState();
  return selectSplitViewOpen(state) && layoutHasThread(state.layout!, threadRef);
}

/** Whether `threadRef` has a pane on screen while a split is shown, not just a chip. */
export function isDrawnInSplit(threadRef: ScopedThreadRef): boolean {
  return !selectOnlyFocusedDrawn(useSplitViewStore.getState()) && isShownInSplit(threadRef);
}

function storeSplitLayout(layout: SplitLayout) {
  const state = useSplitViewStore.getState();
  if (state.layout === layout) return;
  const zoomed = state.zoomed && splitPanes(layout).length > 1;
  useSplitViewStore.setState({ layout, closing: null, zoomed });
  try {
    const encoded = encodeSplitLayout(layout);
    sessionStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, encoded);
    localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, encoded);
  } catch {}
}

function layoutForRoute(
  { layout, closing }: SplitViewState,
  routeRef: ScopedThreadRef,
): SplitLayout {
  if (layout === null) return singlePaneLayout(routeRef);
  const reconciled = reconcileSplitLayout(layout, routeRef);
  return closing !== null && threadKey(closing.target) === threadKey(routeRef)
    ? closePane(reconciled, closing.paneId)
    : reconciled;
}

/** The layout shown at `routeRef`, which is one pane while no split is open. */
export function readSplitLayout(routeRef: ScopedThreadRef): SplitLayout {
  return layoutForRoute(useSplitViewStore.getState(), routeRef);
}

export function updateSplitLayout(
  routeRef: ScopedThreadRef,
  update: (layout: SplitLayout) => SplitLayout,
) {
  storeSplitLayout(update(readSplitLayout(routeRef)));
}

/**
 * Makes `paneId` take the thread a draft on screen becomes. Call it once the route is the draft:
 * at a thread's route the layout follows that thread instead.
 */
export function awaitThreadInPane(paneId: string) {
  const { layout } = useSplitViewStore.getState();
  if (layout !== null) storeSplitLayout(focusPane(layout, paneId));
}

/** Closes the focused pane once the route reaches `target`. Returns the way to call that off. */
export function closeFocusedPaneAt(routeRef: ScopedThreadRef, target: ScopedThreadRef) {
  const layout = readSplitLayout(routeRef);
  storeSplitLayout(layout);
  const closing = { paneId: layout.focusedPaneId, target };
  useSplitViewStore.setState({ closing });
  return () => {
    if (useSplitViewStore.getState().closing === closing) {
      useSplitViewStore.setState({ closing: null });
    }
  };
}

/**
 * The split shown at `routeRef`, or null for the single view. A null route shows no split. A
 * thread that is not `known` to exist takes over the focused pane on screen, not in storage.
 */
export function useSplitLayout(
  routeRef: ScopedThreadRef | null,
  known: boolean,
): SplitLayout | null {
  const background = use(BackgroundThreadContext);
  const state = useSplitViewStore();
  const layout =
    routeRef !== null && selectSplitViewOpen(state) ? layoutForRoute(state, routeRef) : null;
  const storable = known || (state.layout !== null && layoutHasThread(state.layout, routeRef));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the router location is the external source of truth for which pane is focused, and the stored layout follows it
  useEffect(() => {
    if (background || layout === null || !storable) return;
    storeSplitLayout(layout);
  }, [background, layout, storable]);
  return layout !== null && splitPanes(layout).length > 1 ? layout : null;
}
