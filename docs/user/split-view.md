# Split view

On web and desktop, split view shows up to six threads side by side or stacked, so you can watch several agents work and answer them where they are.

## Start a split

Open a thread, then do one of these:

- Press `mod+\` to split right or `mod+shift+\` to split down (`mod` is `Cmd` on macOS, `Ctrl` elsewhere), or run **Split right** or **Split down** from the command palette. The new pane asks you to pick a thread.
- Right-click another thread in the sidebar and choose **Open in split**.

Once split, each pane also has its own split and close buttons.

## Work in panes

- One pane is focused. Choosing a thread in the sidebar that isn't on screen replaces the focused pane's thread. A thread never appears twice: choosing one that is already shown focuses its pane.
- The right panel and terminal drawer belong to the focused pane.
- An amber edge and a status label mark an agent that is waiting on you. Buttons such as approve and decline work right there; clicking or typing in that pane's composer focuses the pane.
- An agent that finishes in a pane you aren't in shows **Done** until you focus that pane.
- Drag a divider to resize. Double-click it to even out every pane in that row or column.
- Closing a pane does not stop its agent. Archiving or deleting the focused thread closes its pane too. The default close shortcut differs between the desktop app and a browser.
- While a terminal is focused, the default split and close shortcuts don't apply.

To see or change shortcuts, including the ones that jump to a numbered pane, see [Keybindings](./keybindings.md).

## Layout and window size

Each window remembers its own layout, and a new window starts from the one last saved. A new thread you haven't sent yet shows on its own; your split returns when you open a thread again.

A split is refused if the window has no room for another pane. If you shrink the window below what the layout needs, only the focused pane shows, with the others listed above it. The layout returns when there is room again.

## On mobile

The mobile app has no split panes. On phones, and on iPads or other tablets when the thread list isn't pinned beside the thread, a row above the thread shows other threads that are working or waiting on you. Tap one to open it. The row follows your thread list filters and leaves out snoozed threads.
