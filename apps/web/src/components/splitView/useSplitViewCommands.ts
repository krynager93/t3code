import { SPLIT_VIEW_KEYBINDING_COMMANDS, type ScopedThreadRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { use, useEffect, useEffectEvent } from "react";

import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { registerCommands } from "../../shortcuts/dispatcher";
import { selectSplitViewOpen, useSplitViewStore } from "../../splitViewStore";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { threadShortcutContext } from "../Sidebar.logic";
import { runSplitViewCommand, type SplitViewCommand } from "./splitPaneActions";

// Not sheets: the focused pane's right panel can be one, and it closes with its pane.
const OPEN_DIALOG_SELECTOR =
  '[data-slot="dialog-popup"][data-open],[data-slot="alert-dialog-popup"][data-open]';

/** The split view shortcuts of the window showing `routeRef`; none on a page without a thread. */
export function useSplitViewCommands(routeRef: ScopedThreadRef | null) {
  const router = useRouter();
  const gt = useGT();
  const active = !use(BackgroundThreadContext) && routeRef !== null;
  const run = useEffectEvent((command: SplitViewCommand) => {
    if (routeRef !== null) runSplitViewCommand(command, { routeRef, router }, gt);
  });
  const readContext = useEffectEvent(() => ({
    ...threadShortcutContext(routeRef),
    // The split also stays up around a thread the layout does not store, as one that can't load.
    splitViewOpen: selectSplitViewOpen(useSplitViewStore.getState()),
  }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the window's split view shortcuts with the key dispatcher
  useEffect(() => {
    if (!active) return;
    return registerCommands(
      Object.fromEntries(
        SPLIT_VIEW_KEYBINDING_COMMANDS.map((command) => [
          command,
          (event: KeyboardEvent) => {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) run(command);
          },
        ]),
      ),
      {
        // Ahead of the terminal and the composer, which take keys for themselves.
        capture: true,
        when: () =>
          !isCommandPaletteOpen() && document.querySelector(OPEN_DIALOG_SELECTOR) === null,
        context: () => readContext(),
      },
    );
  }, [active]);
}
