import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("signs, verifies and settles a ring on Anvil", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/");
  await expect(page.getByText("Anvil · Chain 9800")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to main content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await expect(page.getByText("Solver feed live", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Connect dev wallet" }).click();
  const escrow = page.getByRole("region", { name: "Escrow balances" });
  await expect(escrow.getByTestId("escrow-QOR")).toHaveText("975");
  await expect(escrow.getByTestId("escrow-PLB").getByText("1,025", { exact: true })).toBeVisible();
  await expect(escrow.getByRole("cell", { name: "1025", exact: true })).toBeVisible();
  const verification = page.getByRole("region", { name: "PQC verification" });
  await expect(verification.getByText("2,592 B")).toBeVisible();
  const ticket = page.getByRole("region", { name: "Trade ticket" });
  await ticket.getByRole("button", { name: "Fill unused nonce" }).click();
  await expect(ticket.getByRole("textbox", { name: "Nonce", exact: true })).toHaveValue("1");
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
  await pool.getByRole("tab", { name: "All", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(pool.getByRole("tab", { name: "Open", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await pool.getByRole("button", { name: /Inspect QOR \/ PLB order/ }).click();
  await verification.getByRole("button", { name: "Verify signature" }).click();
  await expect(verification.getByRole("status")).toHaveText(
    "ML-DSA-87 valid · Anvil mock accepted",
  );
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByRole("button", { name: "Solve and settle batch" }).click();
  await expect(escrow.getByTestId("escrow-QOR")).toHaveText("975");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Solve and settle batch" }).click();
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
  await escrow.getByRole("combobox", { name: "Asset", exact: true }).selectOption({ label: "PLB" });
  await escrow.getByLabel(/^Amount \(/).fill("3");
  await escrow.getByRole("button", { name: "Deposit to escrow" }).click();
  await expect(escrow.getByTestId("escrow-PLB").getByText("1,128", { exact: true })).toBeVisible();
  await escrow.getByRole("tab", { name: "Withdraw" }).click();
  await escrow.getByLabel(/^Amount \(/).fill("3");
  await escrow.getByRole("button", { name: "Withdraw from escrow" }).click();
  await expect(escrow.getByTestId("escrow-PLB").getByText("1,125", { exact: true })).toBeVisible();
  await escrow.getByRole("tab", { name: "Deposit" }).click();
  await escrow.getByRole("combobox", { name: "Asset", exact: true }).selectOption({ label: "QOR" });
  await escrow.getByLabel(/^Amount \(/).fill("2");
  await escrow.getByRole("button", { name: "Deposit to escrow" }).click();
  await expect(escrow.getByTestId("escrow-QOR")).toHaveText("877");
  await expect(
    page.getByRole("region", { name: "Live activity" }).getByText("Batch settled", { exact: true }),
  ).toBeVisible();
  await pool.getByRole("tab", { name: "All", exact: true }).click();
  for (const { width, height } of [
    { width: 1440, height: 1000 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width, height });
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"])
      .analyze();
    expect(
      results.violations.filter(({ impact }) => impact === "serious" || impact === "critical"),
      `axe violations at ${width}px`,
    ).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    if (process.env.PLINTH_E2E_SCREENSHOT) {
      const path = process.env.PLINTH_E2E_SCREENSHOT.replace(/\.png$/, "");
      await page.screenshot({ path: `${path}-${width}.png`, fullPage: true });
    }
  }
  expect(errors).toEqual([]);
});
