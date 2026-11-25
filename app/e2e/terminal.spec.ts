import { expect, test } from "@playwright/test";

test("signs, verifies and settles a ring on Anvil", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/");
  await expect(page.getByText("LOCAL DEVNET · ANVIL 9800")).toBeVisible();
  await expect(page.getByText("Streaming", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Connect dev wallet" }).click();
  const escrow = page.getByRole("region", { name: "Escrow & balances" });
  await expect(escrow.getByTestId("escrow-QOR")).toHaveText("975");
  await expect(escrow.getByTestId("escrow-PLB")).toHaveText("1025");
  const verification = page.getByRole("region", { name: "PQC verification" });
  await expect(verification.getByText("2,592 B")).toBeVisible();
  const ticket = page.getByRole("region", { name: "Intent ticket" });
  await ticket.getByRole("button", { name: "Suggest unused nonce" }).click();
  await expect(ticket.getByRole("textbox", { name: "Nonce", exact: true })).toHaveValue("1");
  await ticket.getByLabel("Sell amount").fill("100");
  await ticket.getByLabel("Minimum buy").fill("100");
  await expect(ticket.getByText("Estimated match")).toBeVisible();
  await expect(ticket.getByText("100 PLB", { exact: true })).toBeVisible();
  await ticket.getByRole("button", { name: "Sign & submit intent" }).click();
  await expect(ticket.getByRole("status")).toHaveText("Intent #1 accepted");
  await expect(
    page.getByRole("region", { name: "Live activity" }).getByText("intent.accepted"),
  ).toBeVisible();
  const pool = page.getByRole("region", { name: "Intent pool" });
  await pool.getByRole("tab", { name: "open", exact: true }).click();
  await pool.getByRole("button", { name: "QOR / PLB" }).click();
  await verification.getByRole("button", { name: "Verify signature" }).click();
  await expect(verification.getByRole("status")).toHaveText(
    "ML-DSA-87 valid · Anvil mock accepted",
  );
  await page.getByRole("button", { name: "Trigger Solve & Settle" }).click();
  await expect(page.getByText("Batch settled", { exact: true })).toBeVisible();
  await expect(page.getByText("3 on-chain fills")).toBeVisible();
  await expect(page.getByRole("img", { name: "Directed settlement ring" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Balanced" })).toHaveCount(3);
  await expect(escrow.getByTestId("escrow-QOR")).toHaveText("875");
  await expect(escrow.getByTestId("escrow-PLB")).toHaveText("1125");
  await escrow.getByRole("textbox", { name: "On-chain nonce" }).fill("1");
  await escrow.getByRole("button", { name: "Check nonce" }).click();
  await expect(escrow.getByText("Nonce #1 used")).toBeVisible();
  await escrow.getByRole("combobox", { name: "Asset", exact: true }).selectOption({ label: "PLB" });
  await escrow.getByLabel("Amount", { exact: true }).fill("3");
  await escrow.getByRole("button", { name: "Deposit to escrow" }).click();
  await expect(escrow.getByTestId("escrow-PLB")).toHaveText("1128");
  await escrow.getByRole("tab", { name: "Withdraw" }).click();
  await escrow.getByLabel("Amount", { exact: true }).fill("3");
  await escrow.getByRole("button", { name: "Withdraw from escrow" }).click();
  await expect(escrow.getByTestId("escrow-PLB")).toHaveText("1125");
  await escrow.getByRole("tab", { name: "Deposit" }).click();
  await escrow.getByRole("combobox", { name: "Asset", exact: true }).selectOption({ label: "QOR" });
  await escrow.getByLabel("Amount", { exact: true }).fill("2");
  await escrow.getByRole("button", { name: "Deposit to escrow" }).click();
  await expect(escrow.getByTestId("escrow-QOR")).toHaveText("877");
  await expect(
    page.getByRole("region", { name: "Live activity" }).getByText("batch.settled"),
  ).toBeVisible();
  await pool.getByRole("tab", { name: "all", exact: true }).click();
  if (process.env.PLINTH_E2E_SCREENSHOT)
    await page.screenshot({ path: process.env.PLINTH_E2E_SCREENSHOT, fullPage: true });
  expect(errors).toEqual([]);
});
