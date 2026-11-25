import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

async function expectAccessible(page: Page, state: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"])
    .analyze();
  expect(
    violations.filter(({ impact }) => impact === "serious" || impact === "critical"),
    `axe violations at ${page.viewportSize()?.width}px (${state})`,
  ).toEqual([]);
}

test("signs, verifies and settles a ring on Anvil", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/");
  await expect(page.getByText("Anvil chain 9800")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to main content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await expect(page.getByText("Solver feed live", { exact: true })).toBeVisible();
  const network = page.getByRole("combobox", { name: "Network mode" });
  await network.click();
  await expect(page.getByRole("option", { name: "QoreChain Diana" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(network).toHaveText("Local Devnet");
  await page.getByRole("combobox", { name: "Dev trader" }).click();
  await page.getByRole("option", { name: "Dev trader A" }).click();
  await page.getByRole("button", { name: "Connect dev wallet" }).click();
  const escrow = page.getByRole("region", { name: "Escrow balances" });
  await expect(escrow.getByTestId("escrow-QOR")).toHaveText("975");
  await expect(escrow.getByTestId("escrow-PLB").getByText("1,025", { exact: true })).toBeVisible();
  await expect(escrow.getByRole("cell", { name: "1025", exact: true })).toBeVisible();
  const verification = page.getByRole("region", { name: "PQC verification" });
  await expect(verification.getByText("2,592 B")).toBeVisible();
  const ticket = page.getByRole("region", { name: "Trade ticket" });
  const deadline = ticket.getByRole("combobox", { name: "Deadline" });
  const fifteenMinutes = page.getByRole("option", { name: "15 minutes", exact: true });
  const fiveMinutes = page.getByRole("option", { name: "5 minutes", exact: true });
  const customDeadline = page.getByRole("option", { name: "Custom Unix timestamp" });
  await ticket.getByRole("textbox", { name: "Nonce", exact: true }).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(deadline).toBeFocused();
  await page.keyboard.press("Space");
  await expect(deadline).toHaveAttribute("aria-expanded", "true");
  await expect(fifteenMinutes).toBeFocused();
  await page.keyboard.press("End");
  await expect(customDeadline).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(deadline).toBeFocused();
  await expect(deadline).toHaveText("15 minutes");
  await page.keyboard.press("Enter");
  await expect(fifteenMinutes).toBeFocused();
  await page.keyboard.press("Home");
  await expect(fiveMinutes).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(fifteenMinutes).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(fiveMinutes).toBeFocused();
  await page.keyboard.press("c");
  await expect(customDeadline).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(deadline).toBeFocused();
  await expect(ticket.getByRole("textbox", { name: "Unix timestamp" })).toBeVisible();
  await deadline.click();
  await fifteenMinutes.click();
  await expect(deadline).toBeFocused();
  const nonce = ticket.getByRole("textbox", { name: "Nonce", exact: true });
  await page.keyboard.press("Enter");
  await expect(fifteenMinutes).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(nonce).toBeFocused();
  await expect(deadline).toHaveAttribute("aria-expanded", "false");
  await ticket.getByRole("combobox", { name: "Buy asset" }).click();
  await page.getByRole("option", { name: "PLB", exact: true }).click();
  await ticket.getByRole("button", { name: "Fill unused nonce" }).click();
  await expect(nonce).toHaveValue("1");
  await ticket.getByLabel("Sell amount").fill("100");
  await ticket.getByLabel("Minimum buy").fill("100");
  await expect(ticket.getByText("Estimated match")).toBeVisible();
  await expect(ticket.getByText("100 PLB", { exact: true })).toBeVisible();
  await ticket.getByRole("button", { name: "Sign and submit order" }).click();
  await expect(ticket.getByRole("status")).toHaveText("Order #1 accepted");
  await expect(
    page.getByRole("region", { name: "Live activity" }).getByText("Order accepted"),
  ).toBeVisible();
  const pool = page.getByRole("region", { name: "Order book" });
  const pair = pool.getByRole("combobox", { name: "Pair", exact: true });
  await pair.click();
  await page.getByRole("option", { name: "QOR / PLB", exact: true }).click();
  await expect(pair).toHaveText("QOR / PLB");
  await pool.getByRole("button", { name: "Clear filters" }).click();
  await pool.getByRole("tab", { name: "All", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(pool.getByRole("tab", { name: "Open", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await pool.getByRole("button", { name: /Inspect QOR \/ PLB order/ }).click();
  const verifyOrder = verification.getByRole("combobox", { name: "Order to verify" });
  await verifyOrder.click();
  const selectedOrder = await page.getByRole("option", { selected: true }).innerText();
  await page.getByRole("option", { name: "Select an order" }).click();
  await expect(verifyOrder).toHaveText("Select an order");
  await verifyOrder.click();
  await page.getByRole("option", { name: selectedOrder, exact: true }).click();
  await verification.getByRole("button", { name: "Verify signature" }).click();
  await expect(verification.getByRole("status")).toHaveText(
    "ML-DSA-87 valid · Anvil mock accepted",
  );

  // Dismiss then confirm settlement via accessible ConfirmDialog
  await page.getByRole("button", { name: "Solve and settle batch" }).click();
  const confirmDialog = page.getByRole("dialog", { name: "Settle matching orders now" });
  await expect(confirmDialog).toBeVisible();
  await confirmDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(confirmDialog).toBeHidden();
  await expect(escrow.getByTestId("escrow-QOR")).toHaveText("975");

  await page.getByRole("button", { name: "Solve and settle batch" }).click();
  await expect(confirmDialog).toBeVisible();
  await confirmDialog.getByRole("button", { name: "Solve & settle" }).click();
  await expect(
    page
      .getByRole("region", { name: "Batch settlement" })
      .getByText("Batch settled", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("3 on-chain fills")).toBeVisible();
  await expect(page.getByRole("img", { name: "Directed settlement ring" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Balanced" })).toHaveCount(3);
  await expect(escrow.getByTestId("escrow-QOR")).toHaveText("875");
  await expect(escrow.getByTestId("escrow-PLB").getByText("1,125", { exact: true })).toBeVisible();
  await escrow.getByRole("textbox", { name: "On-chain nonce" }).fill("1");
  await escrow.getByRole("button", { name: "Check nonce" }).click();
  await expect(escrow.getByText("Nonce #1 used")).toBeVisible();
  const escrowAsset = escrow.getByRole("combobox", { name: "Asset", exact: true });
  await escrowAsset.click();
  await page.getByRole("option", { name: "PLB", exact: true }).click();
  await escrow.getByLabel(/^Amount \(/).fill("3");
  await escrow.getByRole("button", { name: "Deposit to escrow" }).click();
  await expect(escrow.getByTestId("escrow-PLB").getByText("1,128", { exact: true })).toBeVisible();
  await escrow.getByRole("tab", { name: "Withdraw" }).click();
  await escrow.getByLabel(/^Amount \(/).fill("3");
  await escrow.getByRole("button", { name: "Withdraw from escrow" }).click();
  await expect(escrow.getByTestId("escrow-PLB").getByText("1,125", { exact: true })).toBeVisible();
  await escrow.getByRole("tab", { name: "Deposit" }).click();
  await escrowAsset.click();
  await page.getByRole("option", { name: "QOR", exact: true }).click();
  await escrow.getByLabel(/^Amount \(/).fill("2");
  await escrow.getByRole("button", { name: "Deposit to escrow" }).click();
  await expect(escrow.getByTestId("escrow-QOR")).toHaveText("877");
  await expect(
    page.getByRole("region", { name: "Live activity" }).getByText("Batch settled", { exact: true }),
  ).toBeVisible();
  await pool.getByRole("tab", { name: "All", exact: true }).click();

  // Route navigation via sidebar
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("button", { name: "Order book" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Order book" })).toBeVisible();
  await nav.getByRole("button", { name: "Settlement" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Batch settlement" })).toBeVisible();
  await nav.getByRole("button", { name: "Verification" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Escrow and PQC verification" }),
  ).toBeVisible();
  await nav.getByRole("button", { name: "Terminal" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Trading terminal" })).toBeVisible();

  // Theme switcher + accessibility across light & dark + desktop (1440) & mobile (390)
  const themeSelect = page.getByRole("combobox", { name: "Theme" });
  const path = process.env.PLINTH_E2E_SCREENSHOT?.replace(/\.png$/, "");

  await themeSelect.click();
  await page.getByRole("option", { name: "Theme: Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expectAccessible(page, "dark desktop");
  if (path) {
    await page.screenshot({ path: `${path}-1440-dark.png`, fullPage: true });
  }

  await themeSelect.click();
  await page.getByRole("option", { name: "Theme: Light" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  for (const { width, height } of [
    { width: 1440, height: 1000 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width, height });
    await expectAccessible(page, "closed");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await expect(page.locator("select")).toHaveCount(0);
    if (path) {
      await page.screenshot({ path: `${path}-${width}.png`, fullPage: true });
    }
    const trigger = width === 390 ? escrowAsset : deadline;
    const menuName = width === 390 ? "Asset" : "Deadline";
    await trigger.evaluate((element) =>
      window.scrollBy(0, element.getBoundingClientRect().bottom - window.innerHeight + 96),
    );
    await trigger.click();
    const listbox = page.getByRole("listbox", { name: menuName });
    await expect(listbox).toBeVisible();
    const bounds = (await listbox.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await expectAccessible(page, "listbox open");
    if (path) {
      await page.screenshot({ path: `${path}-${width}-select.png` });
    }
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  }
  expect(errors).toEqual([]);
});
