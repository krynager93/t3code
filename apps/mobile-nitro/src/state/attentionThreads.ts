import { createAttentionThreadsAtom } from "@t3tools/client-runtime/state/thread-attention";
import { Atom } from "effect/reactivity";

import { preferencesAtom } from "./preferences.ts";
import { workspaceConnections } from "./threadList.ts";
import { environmentProjects, steadyNavigationThreadShellsAtom } from "./threads.ts";

/** The other threads the chip strip above a thread shows. */
export const attentionThreadsAtom = createAttentionThreadsAtom({
  threadsAtom: steadyNavigationThreadShellsAtom,
  filtersAtom: Atom.make((get) => {
    const { threadListFilters, projectGroupingMode } = get(preferencesAtom);
    return { ...threadListFilters, projectGroupingMode };
  }),
  environmentsAtom: workspaceConnections.environmentsAtom,
  projectsAtom: environmentProjects.projectsAtom,
  limit: 6,
});
