import { expect, type Page, test } from "@playwright/test";
import { createPaste } from "./helpers";

/** Width of a small phone: a fixed number, since an overflowing page widens `innerWidth`. */
const WIDTH = 360;
test.use({ viewport: { width: WIDTH, height: 740 } });

const pageWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth);

const WIDE = [
  "# A title that is quite a bit longer than the screen of a small phone",
  "",
  `See https://example.com/${"segment".repeat(20)}`,
  "",
  `|${" column |".repeat(12)}`,
  `|${" --- |".repeat(12)}`,
  `|${" value |".repeat(12)}`,
].join("\n");

test("no screen is wider than a 360px phone, and the title is shown in full", async ({ page }) => {
  await page.goto("./");
  expect(await pageWidth(page)).toBeLessThanOrEqual(WIDTH);

  const title = "Release notes of the third quarter, final version";
  const { shareUrl } = await createPaste(page, {
    content: WIDE,
    title,
    filename: "notes.md",
    nostr: true,
  });
  expect(await pageWidth(page)).toBeLessThanOrEqual(WIDTH);

  await page.goto(shareUrl);
  const heading = page.locator("#sb-view-title");
  await expect(heading).toHaveText(title);
  expect(await heading.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  expect(await pageWidth(page)).toBeLessThanOrEqual(WIDTH);

  await page.getByRole("button", { name: "Rendered Markdown" }).click();
  await expect(page.locator("article.sb-markdown table")).toBeVisible();
  expect(await pageWidth(page)).toBeLessThanOrEqual(WIDTH);
});

test("fields are 16px on a touch screen, so focusing one does not zoom the page", async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "only Chromium emulates a coarse pointer");
  const phone = await browser.newContext({
    viewport: { width: WIDTH, height: 740 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await phone.newPage();
  await page.goto("./");
  for (const field of [
    "#sb-title",
    "#sb-expiry",
    "#sb-password",
    "#sb-theme-code",
    ".cm-content",
  ]) {
    await expect(page.locator(field), field).toHaveCSS("font-size", "16px");
  }
  expect(await pageWidth(page)).toBeLessThanOrEqual(WIDTH);

  const targets = page.locator(
    ".sb-button:visible, .sb-select:visible, .sb-input:visible, .sb-segmented__option:visible",
  );
  const small = await targets.evaluateAll((els) =>
    els
      .map((el) => ({ what: el.id || el.textContent, height: el.getBoundingClientRect().height }))
      .filter(({ height }) => height < 44),
  );
  expect(small).toEqual([]);
  // The result, and links left behind with their fields.
  await createPaste(page, { content: WIDE, title: "W".repeat(60), nostr: true });
  expect(await pageWidth(page)).toBeLessThanOrEqual(WIDTH);
  await page.getByRole("button", { name: "New paste" }).click();
  await expect(page.getByText("before copying its links")).toBeVisible();
  expect(await pageWidth(page)).toBeLessThanOrEqual(WIDTH);
  await phone.close();
});
