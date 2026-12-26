import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const songs = [
  { id: "00000000-0000-4000-8000-000000000001", title: "Come Together", artist: "The Beatles", genres: ["rock"], bpm: 164.8, tempoQuality: 0.93, listenerRank: 8 },
  { id: "00000000-0000-4000-8000-000000000002", title: "Slow Burner", artist: "Test Artist", genres: ["soul"], bpm: 82.3, tempoQuality: 0.95, listenerRank: 300 },
  { id: "00000000-0000-4000-8000-000000000003", title: "Slow Favourite", artist: "Test Artist", genres: ["soul"], bpm: 83, tempoQuality: 0.94, listenerRank: 20 },
  { id: "00000000-0000-4000-8000-000000000004", title: "Electric Feel", artist: "MGMT", genres: ["indie rock"], bpm: 103, tempoQuality: 0.95, listenerRank: 4 },
];

const WOBBLE = [0, 12, -9, 14, -6, 8, -13, 5];

async function openPad(page: Page) {
  await page.route("**/catalog/songs.v2.json", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ version: 2, generatedAt: "2026-09-12T00:00:00Z", songs }),
  }));
  await page.goto("/");
  const pad = page.getByRole("button", { name: "Tap the beat" });
  await expect(pad).toBeVisible();
  return pad;
}

/** Touches the pad at set times, so readings don't depend on how fast the test machine is. */
async function touchPad(page: Page, times: number[], ending: "pointerup" | "pointercancel" = "pointerup") {
  await page.locator(".tap-pad").evaluate((pad, { times, ending }) => {
    for (const time of times) {
      const options = { bubbles: true, pointerId: 7, pointerType: "touch", isPrimary: true };
      const down = new PointerEvent("pointerdown", options);
      Object.defineProperty(down, "timeStamp", { value: time });
      pad.dispatchEvent(down);
      pad.dispatchEvent(new PointerEvent(ending, options));
    }
  }, { times, ending });
}

function tapsAt(bpm: number, count = 16): number[] {
  return Array.from({ length: count }, (_, index) => 1_000 + (index * 60_000) / bpm + WOBBLE[index % WOBBLE.length]);
}

/** Focusing the pad can smooth-scroll it into view, so wait for that to finish. */
async function settledScroll(page: Page): Promise<number> {
  let previous = -1;
  await expect.poll(async () => {
    const current = await page.evaluate(() => window.scrollY);
    const settled = current === previous;
    previous = current;
    return settled;
  }, { intervals: [150] }).toBe(true);
  return previous;
}

test("matches a tapped beat, switches to double time, and saves it to the set", async ({ page }) => {
  const pad = await openPad(page);
  await expect(page.getByRole("button", { name: "Find songs at this tempo" })).toBeDisabled();

  await touchPad(page, tapsAt(82.4));
  await expect(pad).toContainText(/82\.[2-6]BPM/);
  await expect(pad).toContainText("Steady enough to match.");
  await expect(page.getByRole("status").filter({ hasText: /82\.[2-6] BPM, give or take .+ from 16 taps/ })).toBeAttached();

  await page.getByRole("button", { name: /Find songs at 82\.\d BPM/ }).click();
  await expect(page.getByRole("heading", { name: /Songs near 82\.\d BPM/ })).toBeVisible();
  await expect(page.locator("#matches")).toBeFocused();
  await expect(page.getByRole("button", { name: /Flexible/ })).toHaveAttribute("aria-pressed", "true");
  // Both are within the margin of the taps, so the more familiar one leads.
  await expect(page.locator(".match-card h3")).toHaveText(["Slow Favourite", "Slow Burner"]);

  const counts = page.getByRole("group", { name: "How to count your taps" });
  await expect(counts.getByRole("button", { name: /As tapped/ })).toHaveAttribute("aria-pressed", "true");
  await counts.getByRole("button", { name: /Double time/ }).click();
  await expect(page.getByRole("heading", { name: /Songs near 16\d\.\d BPM/ })).toBeVisible();
  await expect(page.locator(".match-card h3")).toHaveText(["Come Together"]);

  await page.getByRole("button", { name: /Save Come Together/ }).click();
  await page.getByRole("button", { name: /My set 1/ }).click();
  const drawer = page.locator("#my-set-drawer");
  await expect(drawer).toContainText("1 saved song from 1 starting point.");
  await expect(drawer).toContainText("Your tapped beat");
});

test("matches slow tapping at double time when the catalog doesn't go that low", async ({ page }) => {
  await openPad(page);
  await touchPad(page, tapsAt(51.5));
  await expect(page.getByText("Songs here run from 82 to 165 BPM, so this matches at double time.")).toBeVisible();
  await page.getByRole("button", { name: /Find songs at 10[23]\.\d BPM/ }).click();
  await expect(page.locator(".match-card h3")).toHaveText(["Electric Feel"]);
});

test("counts each mouse click once", async ({ page }) => {
  const pad = await openPad(page);
  for (const remaining of [3, 2, 1]) {
    await pad.click();
    await expect(pad).toContainText(`${remaining} more`);
    await page.waitForTimeout(300);
  }
  await pad.click();
  await expect(pad).toContainText("BPM");
});

test("taps with the keyboard without scrolling, and counts a held key once", async ({ page }) => {
  const pad = await openPad(page);
  await pad.focus();
  const scrolled = await settledScroll(page);

  await page.keyboard.down("Space");
  await page.waitForTimeout(250);
  await page.keyboard.down("Space");
  await page.keyboard.up("Space");
  await expect(pad).toContainText("3 more taps");

  for (const key of ["Space", "Enter", "Space"]) {
    await page.waitForTimeout(300);
    await page.keyboard.press(key);
  }
  await expect(pad).toContainText("BPM");
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);

  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: /Find songs at/ })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(pad).toBeFocused();
  await expect(pad).toContainText("in time with the song");
});

test("keeps the pad still while the reading around it changes", async ({ page }) => {
  const pad = await openPad(page);
  await page.evaluate(() => document.fonts.ready);
  await pad.focus();
  await settledScroll(page);
  const top = () => pad.evaluate((element) => {
    const section = element.closest(".tap-tempo")!.getBoundingClientRect();
    return [Math.round(section.top), Math.round((element as HTMLElement).offsetHeight)];
  });
  const before = await top();

  for (const [index, time] of tapsAt(51.5, 8).entries()) {
    await touchPad(page, [time]);
    expect(await top(), `after tap ${index + 1}`).toEqual(before);
  }
  await expect(page.getByText(/matches at double time/)).toBeVisible();
  expect(await top()).toEqual(before);
});

test("accepts clicks from assistive technology", async ({ page }) => {
  const pad = await openPad(page);
  await pad.evaluate((element: HTMLElement) => element.click());
  await expect(pad).toContainText("3 more taps");
});

test("keeps the reading when a touch turns into a scroll", async ({ page }) => {
  const pad = await openPad(page);
  await touchPad(page, tapsAt(103));
  await expect(pad).toContainText(/10[23]\.\dBPM/);
  await touchPad(page, [60_000], "pointercancel");
  await expect(pad).toContainText(/10[23]\.\dBPM/);
  await touchPad(page, [60_000]);
  await expect(pad).toContainText("3 more taps");
});

test("clears an abandoned count and keeps a finished one", async ({ page }) => {
  const pad = await openPad(page);
  await touchPad(page, tapsAt(103, 2));
  await expect(pad).toContainText("2 more taps");
  await expect(pad).toContainText("in time with the song", { timeout: 6_000 });

  await touchPad(page, tapsAt(103));
  await expect(pad).toContainText("Averaged from 16 taps", { timeout: 6_000 });
  await expect(pad).toContainText(/10[23]\.\dBPM/);
});

test("has no automated WCAG A/AA violations from tapping to saving", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openPad(page);
  const violations: string[] = [];
  const check = async (state: string) => {
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"])
      .analyze();
    violations.push(...results.violations.flatMap((violation) =>
      violation.nodes.map((node) => `${state} | ${violation.id} | ${node.target.join(" > ")}`)));
  };

  await touchPad(page, tapsAt(82.4, 2));
  await check("counting");
  await touchPad(page, tapsAt(82.4).map((time) => time + 60_000));
  await expect(page.getByRole("button", { name: /Find songs at 82/ })).toBeEnabled();
  await check("reading");
  await page.getByRole("button", { name: /Find songs at 82/ }).click();
  await expect(page.getByRole("group", { name: "How to count your taps" })).toBeVisible();
  await check("tapped matches");
  await page.getByRole("button", { name: /Save Slow Favourite/ }).click();
  await page.getByRole("button", { name: /My set 1/ }).click();
  await expect(page.getByRole("dialog", { name: /My set 1/ })).toBeVisible();
  await check("tapped set");
  expect(violations).toEqual([]);
});
