import {
  closePane,
  reconcileSplitLayout,
  singlePaneLayout,
  SplitLayoutSchema,
  splitPanes,
  type SplitLayout,
} from "@t3tools/client-runtime/state/split-layout";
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
   * The focused pane, once the user closed it. It goes when the route reaches another pane:
   * without it, the route's thread would have no pane and would take over the one left focused.
   */
  readonly closingPaneId: string | null;
}

/**
 * Per window on purpose: windows on different threads each reconcile the layout to their own
 * route, so sharing it through `storage` events would make them overwrite each other forever.
 */
export const useSplitViewStore = create<SplitViewState>(() => ({
  layout: readStoredSplitLayout(),
  closingPaneId: null,
}));

export const selectSplitViewOpen = (state: SplitViewState): boolean =>
  state.layout !== null && splitPanes(state.layout).length > 1;

function storeSplitLayout(layout: SplitLayout) {
  if (useSplitViewStore.getState().layout === layout) return;
  useSplitViewStore.setState({ layout, closingPaneId: null });
  try {
    const encoded = encodeSplitLayout(layout);
    sessionStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, encoded);
    localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, encoded);
  } catch {}
}

function layoutForRoute(
  { layout, closingPaneId }: SplitViewState,
  routeRef: ScopedThreadRef,
): SplitLayout {
  if (layout === null) return singlePaneLayout(routeRef);
  const reconciled = reconcileSplitLayout(layout, routeRef);
  return closingPaneId === null || reconciled.focusedPaneId === closingPaneId
    ? reconciled
    : closePane(reconciled, closingPaneId);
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

export function closeFocusedPaneOnRouteChange(routeRef: ScopedThreadRef) {
  const layout = readSplitLayout(routeRef);
  storeSplitLayout(layout);
  useSplitViewStore.setState({ closingPaneId: layout.focusedPaneId });
}

let pickerFocusPaneId: string | null = null;

/** Has the thread picker of a pane about to mount take DOM focus, once. */
export function focusPickerOnMount(paneId: string) {
  pickerFocusPaneId = paneId;
}

export function takePickerFocus(paneId: string): boolean {
  if (pickerFocusPaneId !== paneId) return false;
  pickerFocusPaneId = null;
  return true;
}

/** The split shown at `routeRef`, or null for the single view. A null route shows no split. */
export function useSplitLayout(routeRef: ScopedThreadRef | null): SplitLayout | null {
  const background = use(BackgroundThreadContext);
  const state = useSplitViewStore();
  const layout =
    routeRef !== null && selectSplitViewOpen(state) ? layoutForRoute(state, routeRef) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the router location is the external source of truth for which pane is focused, and the stored layout follows it
  useEffect(() => {
    if (!background && layout !== null) storeSplitLayout(layout);
  }, [background, layout]);
  return layout !== null && splitPanes(layout).length > 1 ? layout : null;
}
