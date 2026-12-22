import {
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
}

/**
 * Per window on purpose: windows on different threads each reconcile the layout to their own
 * route, so sharing it through `storage` events would make them overwrite each other forever.
 */
export const useSplitViewStore = create<SplitViewState>(() => ({
  layout: readStoredSplitLayout(),
}));

export const selectSplitViewOpen = (state: SplitViewState): boolean =>
  state.layout !== null && splitPanes(state.layout).length > 1;

function storeSplitLayout(layout: SplitLayout) {
  if (useSplitViewStore.getState().layout === layout) return;
  useSplitViewStore.setState({ layout });
  try {
    const encoded = encodeSplitLayout(layout);
    sessionStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, encoded);
    localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, encoded);
  } catch {}
}

const layoutForRoute = (stored: SplitLayout | null, routeRef: ScopedThreadRef) =>
  stored === null ? singlePaneLayout(routeRef) : reconcileSplitLayout(stored, routeRef);

/** Changes the layout shown at `routeRef`; an `update` that returns null (no room) changes nothing. */
export function updateSplitLayout(
  routeRef: ScopedThreadRef,
  update: (layout: SplitLayout) => SplitLayout | null,
) {
  const next = update(layoutForRoute(useSplitViewStore.getState().layout, routeRef));
  if (next !== null) storeSplitLayout(next);
}

export function useSplitLayout(
  routeRef: ScopedThreadRef,
): readonly [SplitLayout, (update: (layout: SplitLayout) => SplitLayout | null) => void] {
  const background = use(BackgroundThreadContext);
  const layout = layoutForRoute(
    useSplitViewStore((state) => state.layout),
    routeRef,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the router location is the external source of truth for which pane is focused, and the stored layout follows it
  useEffect(() => {
    if (!background) storeSplitLayout(layout);
  }, [background, layout]);
  return [layout, (update) => updateSplitLayout(routeRef, update)];
}
