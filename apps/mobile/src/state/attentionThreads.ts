import { createAttentionThreadsAtom } from "@t3tools/client-runtime/state/thread-attention";
import { AsyncResult, Atom } from "effect/reactivity";

import type { Preferences } from "../persistence/mobile-preferences";
import { mobilePreferencesAtom } from "./preferences";
import { resolveMobileProjectGroupingSettings } from "./project-grouping";
import { environmentProjects } from "./projects";
import { steadyNavigationThreadShellsAtom } from "./threads";
import { workspaceConnections } from "./workspace";

/** The other threads the chip strip above a thread shows. */
export const attentionThreadsAtom = createAttentionThreadsAtom({
  threadsAtom: steadyNavigationThreadShellsAtom,
  filtersAtom: Atom.make((get) => {
    const result = get(mobilePreferencesAtom);
    const preferences: Preferences = AsyncResult.isSuccess(result) ? result.value : {};
    return {
      environmentId: preferences.threadListFilters?.environmentId ?? null,
      projectKey: preferences.threadListFilters?.projectKey ?? null,
      projectGroupingMode:
        resolveMobileProjectGroupingSettings(preferences).sidebarProjectGroupingMode,
    };
  }),
  environmentsAtom: workspaceConnections.environmentsAtom,
  projectsAtom: environmentProjects.projectsAtom,
  limit: 6,
});
