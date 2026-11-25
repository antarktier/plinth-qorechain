import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { encodeBatchIntent, signBatchIntent, verifyBatchIntent } from "@plinth/intent";
import { bytesToHex, parseEther, parseUnits, type Address, type PublicClient } from "viem";
import { Escrow, Verification } from "./AccountPanels";
import { devIdentity } from "./dev-keys";
import { Market, type ChainBatch } from "./Market";
import { hydrate, QOR, type Asset, type Draft, type PoolIntent } from "./protocol";
import { Ticket, validateTicket } from "./Ticket";
import { units } from "./ui";
import { connectWallet } from "./wallet";

const token: Asset = {
  symbol: "PLB",
  address: "0x0000000000000000000000000000000000000123",
  decimals: 18,
};

it.each([
  ["8997.999353173164934967", "8,997.999353", token],
  ["8997.5", "8,997.5", token],
  ["-1234.9999999", "-1,235", token],
  ["9007199254740993.123456", "9,007,199,254,740,993.123456", token],
  ["1125.12", "1,125.12", { ...token, decimals: 2 }],
  ["975", "975", token],
] as const)("displays %s as %s and exposes the exact amount", (exact, display, asset) => {
  const baseUnits = parseUnits(exact, asset.decimals);
  render(units(baseUnits, asset));
  const readout = screen.getByTitle(exact);
  const visible = screen.getByText(display, { exact: true });
  expect(readout.contains(visible)).toBe(true);
  if (display !== exact) {
    expect(visible.getAttribute("aria-hidden")).toBe("true");
    expect(readout.querySelector(".sr-only")?.textContent).toBe(exact);
  }
});
const settlement = "0x0000000000000000000000000000000000000321" as Address;
const network = {
  rpc: "http://127.0.0.1:8545",
  solver: "http://127.0.0.1:8787",
  settlement,
  assets: [QOR, token],
};
const identity = devIdentity(0);
const draft: Draft = {
  order: {
    trader: identity.account.address,
    sellToken: QOR.address,
    buyToken: token.address,
    settlement,
    chainId: "9800",
    sellAmount: String(parseEther("5")),
    minBuyAmount: String(parseEther("4")),
    nonce: "3",
    deadline: "4102444800",
  },
  maxSolverFee: "0",
};
const order = hydrate(draft);
const signed = signBatchIntent(order, identity.classical, identity.pq);
const pooled: PoolIntent = {
  id: "intent-3",
  intent: draft,
  signature: bytesToHex(Uint8Array.from(atob(signed.pq!.signature), (c) => c.charCodeAt(0))),
  status: "open",
};

function chooseOption(control: HTMLElement, name: string | RegExp) {
  fireEvent.click(control);
  const option = screen.getByRole("option", { name });
  fireEvent.pointerDown(option);
  fireEvent.click(option);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete window.qorex;
  delete window.ethereum;
});

describe("intent ticket", () => {
  it("rejects repeated assets, fractional overprecision and expired deadlines", () => {
    expect(() => validateTicket(QOR, QOR, "1", "1", "0", "0", draft.order.deadline)).toThrow(
      "two different assets",
    );
    expect(() =>
      validateTicket(QOR, { ...token, decimals: 2 }, "1", "0.001", "0", "0", draft.order.deadline),
    ).toThrow("precision");
    expect(() => validateTicket(QOR, token, "1", "1", "0", "0", "1")).toThrow("future Unix");
  });

  it("requests an unsigned live preview and displays the returned fill and fee", async () => {
    const fetchMock = vi.fn(
      async (_url: string, _request: RequestInit) =>
        new Response(
          JSON.stringify({
            fill: {
              sellAmount: String(parseEther("5")),
              buyAmount: String(parseEther("4")),
              solverFee: "0",
            },
          }),
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const session = await connectWallet(network, true, 0);
    render(
      <Ticket
        assets={network.assets}
        settlement={settlement}
        solver={network.solver}
        session={session}
        intents={[]}
        nonceUsed={async (nonce) => nonce < 2n}
        refresh={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Fill unused nonce" }));
    await waitFor(() =>
      expect((screen.getByRole("textbox", { name: "Nonce" }) as HTMLInputElement).value).toBe("2"),
    );
    const sellAsset = screen.getByRole("combobox", { name: "Sell asset" });
    chooseOption(sellAsset, "PLB");
    expect(screen.getByLabelText("Sell amount (PLB)")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Buy asset" }).getAttribute("aria-invalid")).toBe(
      "true",
    );
    chooseOption(sellAsset, "QOR");
    fireEvent.change(screen.getByLabelText(/^Sell amount/), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText(/^Minimum buy/), { target: { value: "4" } });
    expect((await screen.findByText("4", { exact: true })).closest("dd")?.textContent).toBe(
      "4 PLB",
    );
    expect(screen.getByText("0", { exact: true }).closest("dd")?.textContent).toBe("0 PLB");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(network.solver + "/quote");
    const request = JSON.parse(init.body as string);
    expect(request).toMatchObject({ order: { nonce: "2", chainId: "9800" }, maxSolverFee: "0" });
    expect(request).not.toHaveProperty("signature");
  });
});

describe("wallet integration", () => {
  it("derives a local signer and produces a valid hybrid V2 envelope", async () => {
    const session = await connectWallet(network, true, 0);
    expect(session.address).toBe(identity.account.address);
    expect(verifyBatchIntent(order, await session.sign(order), identity.pq.publicKey)).toBe(true);
  });

  it("connects QoreX and sends the raw V2 payload to the hybrid signer", async () => {
    const native = {
      enable: vi.fn(async () => {}),
      getKey: vi.fn(async () => ({ bech32Address: identity.bech32 })),
      signArbitrary: vi.fn(async () => signed),
    };
    window.qorex = { native };
    const session = await connectWallet(network, false, 0);
    expect(await session.sign(order)).toBe(signed);
    expect(native.enable).toHaveBeenCalledWith("qorechain-diana");
    expect(native.signArbitrary).toHaveBeenCalledWith(
      "qorechain-diana",
      identity.bech32,
      encodeBatchIntent(order),
    );
  });

  it("uses an announced QoreX EVM provider and checks the trader and chain", async () => {
    window.qorex = {
      native: { enable: async () => {}, getKey: async () => ({ bech32Address: identity.bech32 }) },
    };
    const request = vi.fn(async ({ method }: { method: string }) => {
      if (method === "eth_requestAccounts") return [identity.account.address];
      if (method === "eth_chainId") return "0x2648";
      throw new Error(`Unexpected wallet method: ${method}`);
    });
    window.addEventListener(
      "eip6963:requestProvider",
      () =>
        window.dispatchEvent(
          new CustomEvent("eip6963:announceProvider", {
            detail: { info: { rdns: "network.qore.qorex" }, provider: { request } },
          }),
        ),
      { once: true },
    );
    const session = await connectWallet(network, false, 0);
    await session.wallet();
    expect(request.mock.calls.map(([call]) => call.method)).toEqual([
      "eth_requestAccounts",
      "eth_chainId",
    ]);
  });
});

it("filters the pool and renders confirmed ring conservation", () => {
  const filled = {
    trader: draft.order.trader,
    nonce: "3",
    sellToken: QOR.address,
    buyToken: token.address,
    sellAmount: "5",
    buyAmount: "5",
    solverFee: "0",
  };
  const chainBatch: ChainBatch = {
    txHash: `0x${"1".repeat(64)}`,
    solver: settlement,
    count: 2,
    fills: [filled, { ...filled, sellToken: token.address, buyToken: QOR.address, nonce: "4" }],
  };
  render(
    <Market
      intents={[pooled]}
      batches={[]}
      chainBatches={[
        chainBatch,
        { ...chainBatch, txHash: `0x${"2".repeat(64)}`, count: 1, fills: [filled] },
      ]}
      assets={network.assets}
      events={[]}
      now={0}
      local
      solve={() => {}}
      onInspect={() => {}}
      solveState={{ busy: false, message: "", error: false }}
    />,
  );
  expect(screen.getByRole("button", { name: /Inspect QOR \/ PLB order/ })).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox", { name: "Trader address" }), {
    target: { value: "missing" },
  });
  expect(screen.getByText("No orders match these filters.")).toBeTruthy();
  expect(screen.queryByRole("table", { name: "Orders" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(screen.getByRole("table", { name: "Orders" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Live activity" })).toBeNull();
  expect(screen.getByRole("img", { name: "Directed settlement ring" })).toBeTruthy();
  expect(screen.getAllByRole("cell", { name: "Balanced" })).toHaveLength(2);
  chooseOption(screen.getByRole("combobox", { name: "Batch" }), /0x222/);
  expect(screen.getByText("1 on-chain fills")).toBeTruthy();
});

it("reads escrow amounts, nonces, and PQC key metadata and verifies a pooled intent", async () => {
  const session = await connectWallet(network, true, 0);
  const client = {
    getBalance: async () => parseEther("19"),
    readContract: vi.fn(
      async ({ functionName }: { functionName: string }) =>
        ({
          pqcKeyStatus: [true, 1, bytesToHex(identity.pq.publicKey), true],
          pqcVerify: true,
          balanceOf: parseEther("14"),
          escrowBalance: parseEther("7"),
        })[functionName],
    ),
  } as unknown as PublicClient;
  const props = { network, client, session, local: true, revision: 0 };
  render(
    <>
      <Escrow {...props} nonceUsed={async () => true} refresh={() => {}} />
      <Verification {...props} intents={[pooled]} selected={pooled.id} onSelect={() => {}} />
    </>,
  );
  const escrow = within(screen.getByRole("region", { name: "Escrow balances" }));
  await waitFor(() => expect(escrow.getByTestId("escrow-QOR").textContent).toBe("7"));
  fireEvent.click(escrow.getByRole("button", { name: "Check nonce" }));
  expect(await escrow.findByText("Nonce #0 used")).toBeTruthy();
  expect(await screen.findByText("2,592 B")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Verify signature" }));
  expect(await screen.findByText("ML-DSA-87 valid · Anvil mock accepted")).toBeTruthy();
});

it("shows setup prompts without empty grids, signing controls, or verification placeholders", () => {
  const props = {
    network: { ...network, settlement: undefined, solver: "" },
    client: {} as PublicClient,
    local: false,
    revision: 0,
  };
  const nonceUsed = async () => false;
  const refresh = () => {};
  render(
    <>
      <Ticket
        assets={network.assets}
        solver=""
        intents={[]}
        nonceUsed={nonceUsed}
        refresh={refresh}
      />
      <Escrow {...props} nonceUsed={nonceUsed} refresh={refresh} />
      <Verification {...props} intents={[]} selected="" onSelect={() => {}} />
      <Market
        intents={[]}
        batches={[]}
        chainBatches={[]}
        assets={network.assets}
        events={[]}
        hasSolver={false}
        hasSettlement={false}
        now={0}
        local={false}
        solve={() => {}}
        onInspect={() => {}}
        solveState={{ busy: false, message: "", error: false }}
      />
    </>,
  );
  expect(screen.getByText("Configure the settlement contract to place orders.")).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("combobox")).toBeNull();
});

import { AppShell, ConfirmDialog, SegmentedTabs } from "./components";

describe("shared kit controls", () => {
  it("navigates segmented tabs with Arrow, Home, and End keys", () => {
    const onChange = vi.fn();
    render(
      <SegmentedTabs
        label="Order status"
        value="all"
        onChange={onChange}
        options={[
          { value: "all", label: "All" },
          { value: "open", label: "Open" },
          { value: "settled", label: "Settled" },
        ]}
      />,
    );
    const allTab = screen.getByRole("tab", { name: "All" });
    allTab.focus();
    fireEvent.keyDown(allTab, { key: "ArrowRight" });
    expect(onChange).toHaveBeenCalledWith("open");
    fireEvent.keyDown(allTab, { key: "End" });
    expect(onChange).toHaveBeenCalledWith("settled");
    fireEvent.keyDown(allTab, { key: "Home" });
    expect(onChange).toHaveBeenCalledWith("all");
  });

  it("wires ConfirmDialog actions and AppShell Alt+digit shortcuts", () => {
    const onNavigate = vi.fn();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <AppShell
        brandName="Plinth"
        nav={[
          { id: "/", label: "Terminal", icon: null },
          { id: "/orders", label: "Order book", icon: null },
        ]}
        active="/"
        onNavigate={onNavigate}
      >
        <ConfirmDialog
          open
          title="Confirm settlement"
          description="Cannot be undone."
          confirmLabel="Confirm"
          onConfirm={onConfirm}
          onCancel={onCancel}
        />
      </AppShell>,
    );
    fireEvent.keyDown(window, { key: "2", altKey: true });
    expect(onNavigate).toHaveBeenCalledWith("/orders");
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
