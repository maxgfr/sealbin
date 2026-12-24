import { expect, type Page, test } from "@playwright/test";
import { codeLines, createPaste, pasteInEditor, readResult, typeInEditor } from "./helpers";

const editor = (page: Page) => page.getByRole("textbox", { name: "Paste content" });

/** Whether closing or reloading the tab would ask first. */
/** Poll it for "no longer asks": the page says "copied" first, and lets go of the text a render later. */
const asksBeforeLeaving = (page: Page) =>
  page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));

/** Replaces the clipboard by one that accepts or refuses; call before the first navigation. */
async function fakeClipboard(page: Page, accepts: boolean): Promise<void> {
  await page.addInitScript((ok) => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: () =>
          ok ? Promise.resolve() : Promise.reject(new DOMException("denied", "NotAllowedError")),
      },
    });
    document.execCommand = () => false;
  }, accepts);
}

/**
 * Stands between the page and the relay: `hold` keeps events back, `holdReads` the queries, and
 * `refuse` answers no. `sent` counts the events the page asked to publish.
 */
async function relayGate(page: Page) {
  const gate = {
    refuse: false,
    hold: false,
    holdReads: false,
    held: [] as (() => void)[],
    sent: 0,
  };
  await page.routeWebSocket(/127\.0\.0\.1:4174/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const text = String(message);
      if (gate.holdReads && text.startsWith('["REQ"')) {
        gate.held.push(() => server.send(message));
        return;
      }
      if (!text.startsWith('["EVENT"')) return server.send(message);
      gate.sent++;
      if (gate.refuse) {
        const [, event] = JSON.parse(text) as [string, { id: string }];
        ws.send(JSON.stringify(["OK", event.id, false, "blocked: test"]));
      } else if (gate.hold) gate.held.push(() => server.send(message));
      else server.send(message);
    });
  });
  return gate;
}

test("unsealed text survives the brand link and the n shortcut", async ({ page }) => {
  await page.goto("./");
  await expect.poll(() => asksBeforeLeaving(page)).toBe(false);
  await page.locator("#sb-title").fill("Draft");
  await typeInEditor(page, "half an hour of notes");
  await page.locator("#sb-expiry").selectOption({ label: "1 hour" });
  expect(await asksBeforeLeaving(page)).toBe(true);

  await page.getByRole("link", { name: "sealbin" }).click();
  await expect(editor(page)).toHaveText("half an hour of notes");
  await expect(page.locator("#sb-title")).toHaveValue("Draft");
  await expect(page.locator("#sb-expiry")).toHaveValue("1h");

  await page.locator(".sb-header__help").focus();
  await page.keyboard.press("n");
  await expect(editor(page)).toHaveText("half an hour of notes");
});

test("a fork asks before it replaces unsealed text", async ({ page, browser }) => {
  const author = await browser.newContext();
  const { shareUrl } = await createPaste(await author.newPage(), { content: "someone else's" });
  await author.close();

  await page.goto("./");
  await typeInEditor(page, "my own text");
  await page.evaluate((hash) => {
    location.hash = hash;
  }, new URL(shareUrl).hash);
  await expect(page.locator("section.sb-code")).toBeVisible();

  page.once("dialog", (dialog) => dialog.dismiss());
  await page.keyboard.press("f");
  await expect(page.locator("section.sb-code")).toBeVisible();
  await page.keyboard.press("n");
  await expect(editor(page)).toHaveText("my own text");
});

test("links left behind uncopied are offered again until they are copied", async ({ page }) => {
  await fakeClipboard(page, true);
  await createPaste(page, { content: "sealed", title: "Report", nostr: true });
  expect(await asksBeforeLeaving(page)).toBe(true);
  await page.getByRole("button", { name: "New paste" }).click();

  const notice = page.getByText("You left “Report” before copying its links.");
  await expect(notice).toBeVisible();
  expect(await asksBeforeLeaving(page)).toBe(true);
  await page.getByRole("button", { name: "Copy its link" }).click();
  await page.getByRole("button", { name: "Copy its delete link" }).click();
  await expect(page.getByText("You left “Report”")).toHaveCount(0);
  await expect.poll(() => asksBeforeLeaving(page)).toBe(false);
});

test("a deletion that ends late does not touch the next paste", async ({ page }) => {
  const gate = await relayGate(page);
  await createPaste(page, { content: "first", title: "First", nostr: true });
  gate.hold = true;
  await page.getByRole("button", { name: "Delete now" }).click();
  await expect.poll(() => gate.held.length).toBeGreaterThan(0);
  gate.hold = false;

  await page.getByRole("button", { name: "New paste" }).click();
  await expect(page.getByText("You left “First”")).toBeVisible();
  await typeInEditor(page, "second");
  await page.getByRole("button", { name: /^Create/ }).click();
  const { deleteUrl } = await readResult(page);
  await expect(page.getByRole("button", { name: "Delete now" })).toBeEnabled();
  for (const send of gate.held) send();

  await expect(page.getByText("“First” deleted")).toBeVisible();
  await expect(page.locator("#sb-delete-url")).toHaveValue(deleteUrl ?? "");
  await expect(page.getByText("Paste deleted.")).toHaveCount(0);
  await page.getByRole("button", { name: "New paste" }).click();
  await expect(page.getByText("You left “Untitled paste”")).toBeVisible();
  await expect(page.getByText("You left “First”")).toHaveCount(0);
});

test("closing after a link paste asks until the link is copied", async ({ page }) => {
  await fakeClipboard(page, true);
  await createPaste(page, { content: "only in the link" });
  expect(await asksBeforeLeaving(page)).toBe(true);
  await page.getByRole("button", { name: "Copy link" }).click();
  await expect(page.getByText("Link copied")).toBeVisible();
  await expect.poll(() => asksBeforeLeaving(page)).toBe(false);
});

test("a QR code that could not be drawn does not count as sharing the link", async ({
  browser,
}) => {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  await createPaste(page, { content: "only in the link" });
  await page.route(/\/assets\/[^/]+\.js$/, (r) => r.abort());
  await page.getByRole("button", { name: "QR code" }).click();
  await expect(page.getByText("The QR code could not be drawn")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  expect(await asksBeforeLeaving(page)).toBe(true);
  await page.getByRole("button", { name: "New paste" }).click();
  await expect(page.getByText("You left “Untitled paste” before copying its link.")).toBeVisible();

  // Drawn, it does.
  const online = await context.newPage();
  await createPaste(online, { content: "shown as a code" });
  await online.getByRole("button", { name: "QR code" }).click();
  await expect(online.getByRole("img", { name: "QR code of the link" })).toBeVisible();
  await expect.poll(() => asksBeforeLeaving(online)).toBe(false);
  await context.close();
});

test("a copy the browser refuses is not said to be done", async ({ page }) => {
  await fakeClipboard(page, false);
  await createPaste(page, { content: "only in the link" });
  await page.getByRole("button", { name: "Copy link" }).click();
  await expect(page.getByText("Could not copy: the browser refused.")).toBeVisible();
  await expect(page.getByText("Link copied")).toHaveCount(0);
  expect(await asksBeforeLeaving(page)).toBe(true);
});

test("a link left behind can be selected when the browser refuses to copy it", async ({ page }) => {
  await fakeClipboard(page, false);
  const { shareUrl } = await createPaste(page, { content: "only in the link", title: "Report" });
  await page.getByRole("button", { name: "New paste" }).click();
  await page.getByRole("button", { name: "Copy its link" }).click();
  await expect(page.getByText("Could not copy: the browser refused.")).toBeVisible();

  const link = page.getByRole("textbox", { name: "Link of “Report”" });
  await expect(link).toHaveValue(shareUrl);
  await link.focus();
  const selected = await link.evaluate(
    (el: HTMLInputElement) => (el.selectionEnd ?? 0) - (el.selectionStart ?? 0),
  );
  expect(selected).toBe(shareUrl.length);
  // Copied by hand, it needs no keeping.
  await link.dispatchEvent("copy");
  await expect(page.getByText("You left “Report”")).toHaveCount(0);
});

test("a file dropped beside the editor opens in it instead of replacing the page", async ({
  page,
}) => {
  await page.goto("./");
  const prevented = await page.locator("#sb-expiry").evaluate((el) => {
    const data = new DataTransfer();
    data.items.add(new File(["dropped text"], "dropped.txt", { type: "text/plain" }));
    const drop = new DragEvent("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: data });
    return !el.dispatchEvent(drop);
  });
  expect(prevented).toBe(true);
  await expect(editor(page)).toHaveText("dropped text");
  await expect(page.locator("#sb-filename")).toHaveValue("dropped.txt");
});

test("the form is frozen while sealing, and leaving then keeps the links", async ({ page }) => {
  const gate = await relayGate(page);
  gate.hold = true;
  await page.goto("./");
  await typeInEditor(page, "slow network");
  await page.getByRole("button", { name: "Short link (Nostr)" }).click();
  await page.getByRole("button", { name: /^Create/ }).click();
  await expect.poll(() => gate.held.length).toBeGreaterThan(0);
  await expect(page.locator(".sb-compose[inert] .cm-content")).toHaveText("slow network");

  await page.getByRole("link", { name: "sealbin" }).click();
  await expect(page.locator(".sb-compose[inert]")).toHaveCount(0);
  for (const send of gate.held) send();
  await expect(page.getByText("You left “Untitled paste” before copying its links.")).toBeVisible();
});

test("burn: the paste is said to be destroyed only once a relay confirmed", async ({
  page,
  browser,
}) => {
  await fakeClipboard(page, true);
  const { shareUrl } = await createPaste(page, { content: "read once", burn: true });

  const reader = await browser.newContext();
  const view = await reader.newPage();
  const gate = await relayGate(view);
  await view.goto(shareUrl);
  await expect(view.locator("#sb-burn-title")).toBeVisible();
  gate.refuse = true;
  await view.getByRole("button", { name: "Reveal and destroy" }).click();
  expect((await codeLines(view)).join("\n")).toBe("read once");
  await expect(view.getByText("No relay confirmed")).toBeVisible({ timeout: 15_000 });
  await expect(view.getByText("This paste is destroyed")).toHaveCount(0);

  gate.refuse = false;
  await view.getByRole("button", { name: "Destroy it now" }).click();
  await expect(view.getByText("This paste is destroyed")).toBeVisible({ timeout: 15_000 });
  await expect(view.getByRole("button", { name: "Destroy it now" })).toHaveCount(0);
  await reader.close();
});

test("burn: leaving before the paste shows does not destroy it", async ({ page, browser }) => {
  const { shareUrl } = await createPaste(page, { content: "never seen", burn: true });
  const reader = await browser.newContext();
  const view = await reader.newPage();
  const gate = await relayGate(view);
  await view.goto(shareUrl);
  await expect(view.locator("#sb-burn-title")).toBeVisible();
  gate.holdReads = true;
  await view.getByRole("button", { name: "Reveal and destroy" }).click();
  await expect.poll(() => gate.held.length).toBeGreaterThan(0);

  await view.getByRole("link", { name: "sealbin" }).click();
  await expect(editor(view)).toBeVisible();
  gate.holdReads = false;
  for (const send of gate.held) send();
  // Time for the answer to come, and for the destruction that must not follow.
  await view.waitForTimeout(2_000);
  expect(gate.sent).toBe(0);

  await view.goto(shareUrl);
  await view.getByRole("button", { name: "Reveal and destroy" }).click();
  expect((await codeLines(view)).join("\n")).toBe("never seen");
  await reader.close();
});

test("burn: the last copy of the text is not left without asking", async ({ page, browser }) => {
  const { shareUrl } = await createPaste(page, { content: "last copy", burn: true });
  const reader = await browser.newContext();
  const view = await reader.newPage();
  await fakeClipboard(view, true);
  await view.goto(shareUrl);
  await view.getByRole("button", { name: "Reveal and destroy" }).click();
  await expect(view.getByText("This paste is destroyed")).toBeVisible({ timeout: 15_000 });
  await expect(view.locator("#sb-view-title")).toBeFocused();
  expect(await asksBeforeLeaving(view)).toBe(true);

  view.once("dialog", (dialog) => dialog.dismiss());
  await view.keyboard.press("n");
  await expect(view.locator("section.sb-code")).toBeVisible();

  await view.keyboard.press("c");
  await expect(view.getByText("Content copied")).toBeVisible();
  await expect.poll(() => asksBeforeLeaving(view)).toBe(false);
  await view.keyboard.press("n");
  await expect(editor(view)).toBeVisible();
  await reader.close();
});

test("burn: the Back button asks too before it leaves the last copy", async ({ page, browser }) => {
  const { shareUrl } = await createPaste(page, { content: "last copy", burn: true });
  const reader = await browser.newContext();
  const view = await reader.newPage();
  await view.goto("./#/");
  await expect(editor(view)).toBeVisible();
  // The link opened in the tab of the app: Back stays in the page, no unload asks.
  await view.goto(shareUrl);
  await view.getByRole("button", { name: "Reveal and destroy" }).click();
  await expect(view.getByText("This paste is destroyed")).toBeVisible({ timeout: 15_000 });

  for (let i = 0; i < 2; i++) {
    const asked = view.waitForEvent("dialog").then((dialog) => dialog.dismiss());
    await view.evaluate(() => history.back());
    await asked;
    expect((await codeLines(view)).join("\n")).toBe("last copy");
  }
  view.once("dialog", (dialog) => dialog.accept());
  await view.evaluate(() => history.back());
  await expect(editor(view)).toBeVisible();
  await reader.close();
});

test("burn: a download that may not have been saved does not end the warning", async ({
  page,
  browser,
}) => {
  const { shareUrl } = await createPaste(page, { content: "last copy", burn: true });
  const reader = await browser.newContext();
  const view = await reader.newPage();
  await view.goto(shareUrl);
  await view.getByRole("button", { name: "Reveal and destroy" }).click();
  await expect(view.getByText("This paste is destroyed")).toBeVisible({ timeout: 15_000 });
  const [download] = await Promise.all([view.waitForEvent("download"), view.keyboard.press("d")]);
  await download.cancel();
  expect(await asksBeforeLeaving(view)).toBe(true);

  const [dialog] = await Promise.all([
    view.waitForEvent("dialog").then(async (d) => {
      await d.dismiss();
      return d;
    }),
    view.keyboard.press("n"),
  ]);
  expect(dialog.message()).toContain("if it was saved");
  await expect(view.locator("section.sb-code")).toBeVisible();
  await reader.close();
});

test("burn: a fork of the last copy is not lost on reload", async ({ page, browser }) => {
  const { shareUrl } = await createPaste(page, { content: "only here now", burn: true });
  const reader = await browser.newContext();
  const view = await reader.newPage();
  await view.goto(shareUrl);
  await view.getByRole("button", { name: "Reveal and destroy" }).click();
  await expect(view.getByText("This paste is destroyed")).toBeVisible({ timeout: 15_000 });
  await view.keyboard.press("f");
  await expect(editor(view)).toHaveText("only here now");
  expect(await asksBeforeLeaving(view)).toBe(true);
  // Like any text not sealed yet, it survives a trip to another screen.
  await view.getByRole("link", { name: "sealbin" }).click();
  await expect(editor(view)).toHaveText("only here now");
  await reader.close();
});

test("line numbers do not each carry the whole paste, and still link to their line", async ({
  page,
}) => {
  const content = Array.from({ length: 2_000 }, (_, i) => `${i} ${Math.sin(i)}`).join("\n");
  const { shareUrl } = await createPaste(page, { content, paste: true });
  await page.goto(shareUrl);
  const numbers = page.locator("a.sb-code__number");
  await expect(numbers).toHaveCount(2_000);
  const total = await numbers.evaluateAll((links) =>
    links.reduce((sum, a) => sum + (a.getAttribute("href") ?? "").length, 0),
  );
  expect(total).toBeLessThan(5 * shareUrl.length);

  const fifth = page.getByRole("link", { name: "Line 5", exact: true });
  await fifth.focus();
  await expect(fifth).toHaveAttribute("href", `${new URL(shareUrl).hash}&L5`);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`${shareUrl}&L5`);
  await expect(page.locator("#L5")).toHaveClass(/is-highlighted/);
});

test("a paste of 60,000 lines opens as one block", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("./");
  await pasteInEditor(page, "line\n".repeat(60_000));
  await page.getByRole("button", { name: /^Create/ }).click();
  const { shareUrl } = await readResult(page);
  await page.goto(shareUrl);
  await expect(page.getByText("Line numbers are off over 50,000 lines.")).toBeVisible();
  await expect(page.locator(".sb-code__line")).toHaveCount(0);
  const length = await page.locator("section.sb-code").evaluate((el) => el.textContent?.length);
  expect(length).toBe(300_000);
});

test("the password can be shown before sealing", async ({ page }) => {
  await page.goto("./");
  const password = page.locator("#sb-password");
  await password.fill("correct horse");
  await expect(password).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(password).toHaveAttribute("type", "text");
  await expect(password).toHaveValue("correct horse");
});

test("copying a part of a link does not count as having the link", async ({ page }) => {
  await createPaste(page, { content: "only in the link", title: "Report" });
  const copyPart = (el: HTMLInputElement) => {
    el.setSelectionRange(0, 8);
    el.dispatchEvent(new ClipboardEvent("copy", { bubbles: true }));
  };
  await page.locator("#sb-share-url").evaluate(copyPart);
  expect(await asksBeforeLeaving(page)).toBe(true);
  await page.getByRole("button", { name: "New paste" }).click();

  await page.getByRole("textbox", { name: "Link of “Report”" }).evaluate(copyPart);
  await expect(page.getByText("You left “Report” before copying its link.")).toBeVisible();
});

test("a deletion under way cannot be taken for one that was called off", async ({ page }) => {
  const { deleteUrl } = await createPaste(page, { content: "to delete", nostr: true });
  const gate = await relayGate(page);
  await page.goto("about:blank");
  await page.goto(deleteUrl ?? "");
  const keep = page.getByRole("button", { name: "Keep it" });
  await expect(keep).toBeEnabled();
  gate.hold = true;
  await page.getByRole("button", { name: "Delete paste" }).click();
  await expect.poll(() => gate.held.length).toBeGreaterThan(0);
  await expect(keep).toBeDisabled();
  gate.hold = false;
  for (const send of gate.held) send();
  await expect(page.getByRole("heading", { name: "Paste deleted" })).toBeVisible();
});

test("a fork that ends late does not take the reader away from the next paste", async ({
  page,
  browser,
}) => {
  const first = await createPaste(page, { content: "first text", filename: "notes.txt" });
  const second = await createPaste(page, { content: "second text", title: "Second" });

  const context = await browser.newContext({ serviceWorkers: "block" });
  const reader = await context.newPage();
  await reader.goto(first.shareUrl);
  await expect(reader.locator("section.sb-code")).toBeVisible();
  let hold = true;
  const held: (() => void)[] = [];
  await reader.route(/\/assets\/[^/]+\.js$/, (r) => {
    if (hold) held.push(() => void r.continue());
    else void r.continue();
  });
  await reader.keyboard.press("f");
  await expect.poll(() => held.length).toBeGreaterThan(0);
  await reader.evaluate((hash) => {
    location.hash = hash;
  }, new URL(second.shareUrl).hash);
  await expect(reader.locator("#sb-view-title")).toHaveText("Second");

  hold = false;
  for (const go of held) go();
  await reader.waitForLoadState("networkidle");
  await reader.waitForTimeout(500);
  await expect(reader.locator("#sb-view-title")).toHaveText("Second");
  await context.close();
});
