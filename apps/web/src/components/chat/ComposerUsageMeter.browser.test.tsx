import type { UsageMeter } from "@t3tools/client-runtime/state/usage-meter";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { ComposerUsageMeter } from "./ComposerUsageMeter";

const NOW = Date.parse("2026-12-21T12:00:00.000Z");

const meter: UsageMeter = {
  accountLabel: "Claude",
  accountCount: 1,
  windows: [
    { id: "session", label: "Session", usedPercent: 42, level: "normal" },
    { id: "weekly", label: "Weekly", usedPercent: 18, level: "normal" },
  ],
  nextResetAt: "2026-12-21T14:00:00.000Z",
  context: { usedTokens: 61_000, maxTokens: 200_000, level: "normal" },
};

it("shows remaining percent, the next reset and context", async () => {
  await using screen = await render(
    <ComposerUsageMeter
      meter={meter}
      now={NOW}
      showUsed={false}
      timestampFormat="locale"
      onOpen={undefined}
    />,
  );
  const text = screen.container.textContent ?? "";
  expect(text).toMatch(
    /^Claude · Session 58% left · Weekly 82% left · resets .+ · Context 61k \/ 200k$/,
  );
});

it("shows used percent when asked", async () => {
  await using screen = await render(
    <ComposerUsageMeter
      meter={meter}
      now={NOW}
      showUsed
      timestampFormat="locale"
      onOpen={undefined}
    />,
  );
  expect(screen.container.textContent).toContain("Session 42% used");
});

it("marks a critical window and prefixes multiple accounts", async () => {
  await using screen = await render(
    <ComposerUsageMeter
      now={NOW}
      meter={{
        ...meter,
        accountLabel: null,
        accountCount: 2,
        nextResetAt: null,
        context: null,
        windows: [{ id: "session", label: "Session", usedPercent: 97, level: "critical" }],
      }}
      showUsed={false}
      timestampFormat="locale"
      onOpen={undefined}
    />,
  );
  expect(screen.container.textContent).toBe("Session 3% left · 2 accounts");
  expect(screen.container.querySelector('[data-level="critical"]')?.textContent).toBe(
    "Session 3% left",
  );
});

it("shows context alone, without max", async () => {
  await using screen = await render(
    <ComposerUsageMeter
      now={NOW}
      meter={{
        ...meter,
        accountLabel: null,
        accountCount: 0,
        windows: [],
        nextResetAt: null,
        context: { usedTokens: 61_000, maxTokens: null, level: "normal" },
      }}
      showUsed={false}
      timestampFormat="locale"
      onOpen={undefined}
    />,
  );
  expect(screen.container.textContent).toBe("Context 61k");
});

it("renders nothing without a meter", async () => {
  await using screen = await render(
    <ComposerUsageMeter
      meter={null}
      now={NOW}
      showUsed={false}
      timestampFormat="locale"
      onOpen={undefined}
    />,
  );
  expect(screen.container.textContent).toBe("");
});

it("opens on click when it can, and is plain text when it cannot", async () => {
  const onOpen = vi.fn();
  {
    await using screen = await render(
      <ComposerUsageMeter
        meter={meter}
        now={NOW}
        showUsed={false}
        timestampFormat="locale"
        onOpen={onOpen}
      />,
    );
    await page.getByRole("button", { name: /Usage:/ }).click();
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.container.querySelector("button")).not.toBeNull();
  }
  await using plain = await render(
    <ComposerUsageMeter
      meter={meter}
      now={NOW}
      showUsed={false}
      timestampFormat="locale"
      onOpen={undefined}
    />,
  );
  expect(plain.container.querySelector("button")).toBeNull();
});
