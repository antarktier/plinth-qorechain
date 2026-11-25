import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { batchAbi } from "@plinth/intent";
import { ArrowLeftRight, GitMerge, KeyRound, ListOrdered, Wallet } from "lucide-react";
import { createPublicClient, getAddress, http, parseEventLogs, type Hex } from "viem";
import { Escrow, Verification } from "./AccountPanels";
import {
  AppShell,
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  Select,
  type NavItem,
} from "./components";
import { Market, type ChainBatch, type ChainFill, type FeedEvent } from "./Market";
import {
  api,
  chainFor,
  hydrate,
  QOR,
  settlementAbi,
  type Asset,
  type Batch,
  type Network,
  type PoolIntent,
} from "./protocol";
import { Ticket } from "./Ticket";
import { Account, errorText, timeNow, Tx } from "./ui";
import { connectWallet, type Session } from "./wallet";

const env = import.meta.env;
const localApi = env.VITE_LOCAL_SOLVER_URL || "http://127.0.0.1:8787";
const dianaAssets: Asset[] = [
  { symbol: "PLB", address: "0x51b21E24993802E47F26c7fff2A54B5D043De741", decimals: 6 },
  { symbol: "PLC", address: "0x980D3fec579eFC005f882D30B5AC6cf34c1E0486", decimals: 6 },
];
const diana: Network = {
  rpc: env.VITE_DIANA_RPC_URL || "https://evm-testnet.qore.host",
  rest: env.VITE_DIANA_REST_URL || "https://api-testnet.qore.host",
  solver: env.VITE_DIANA_SOLVER_URL || "",
  settlement: getAddress(env.VITE_DIANA_SETTLEMENT || "0x59f93023192F023F041a088612c7eBF6217de452"),
  assets: [
    QOR,
    ...(env.VITE_DIANA_ASSETS ? (JSON.parse(env.VITE_DIANA_ASSETS) as Asset[]) : dianaAssets),
  ],
  fromBlock: env.VITE_DIANA_FROM_BLOCK || "10706787",
};

type Status = {
  settlement: string;
  chainId: number;
  poolDepth: number;
  dryRun: boolean;
  lastError?: string;
};
type ThemeMode = "system" | "light" | "dark";
const ROUTES = ["/", "/orders", "/settlement", "/verify"] as const;
type Route = (typeof ROUTES)[number];

const THEME_STORAGE_KEY = "plinth-theme";
const emptyState = { busy: false, message: "", error: false };

const routeTitles: Record<Route, string> = {
  "/": "Trading terminal",
  "/orders": "Order book",
  "/settlement": "Batch settlement",
  "/verify": "Escrow and PQC verification",
};

function initialRoute(): Route {
  if (typeof window === "undefined") return "/";
  const path = window.location.pathname;
  return (ROUTES as readonly string[]).includes(path) ? (path as Route) : "/";
}

function initialTheme(): ThemeMode {
  if (typeof window === "undefined") return "system";
  const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
  return saved === "light" || saved === "dark" || saved === "system" ? saved : "system";
}

function PlinthMark() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="2" y="16" width="20" height="4.5" rx="1.5" fill="var(--ink)" />
      <rect x="5" y="9.5" width="14" height="4.5" rx="1.5" fill="var(--accent)" />
      <rect x="8.5" y="4" width="7" height="3.5" rx="1" fill="var(--ink)" opacity="0.72" />
    </svg>
  );
}

export function App() {
  const [localConfig, setLocalConfig] = useState<Network>();
  const [mode, setMode] = useState<"diana" | "local" | "loading">("loading");
  const [route, setRoute] = useState<Route>(initialRoute);
  const [theme, setTheme] = useState<ThemeMode>(initialTheme);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") delete root.dataset.theme;
    else root.dataset.theme = theme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      /* ignore storage errors */
    }
  }, [theme]);

  useEffect(() => {
    const onPop = () => setRoute(initialRoute());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const navigate = useCallback((nextId: Route) => {
    setRoute(nextId);
    if (typeof window !== "undefined" && window.location.pathname !== nextId) {
      window.history.pushState(null, "", nextId);
    }
  }, []);

  useEffect(() => {
    if (!env.VITE_LOCAL_SOLVER_URL && !["localhost", "127.0.0.1"].includes(location.hostname)) {
      setMode("diana");
      return;
    }
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    void fetch(`${localApi}/config`, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("No local devnet");
        return response.json();
      })
      .then(
        (config: Network) => {
          if (active) {
            setLocalConfig(config);
            setMode((current) => (current === "loading" ? "local" : current));
          }
        },
        () => {
          if (active) setMode((current) => (current === "loading" ? "diana" : current));
        },
      );
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, []);

  async function switchMode(value: "local" | "diana") {
    setMode(value);
    if (value === "local") {
      try {
        setLocalConfig(await api<Network>(localApi, "/config"));
      } catch {
        setLocalConfig(undefined);
      }
    }
  }

  const navItems: NavItem<Route>[] = [
    { id: "/", label: "Terminal", icon: <ArrowLeftRight size={17} aria-hidden="true" /> },
    { id: "/orders", label: "Order book", icon: <ListOrdered size={17} aria-hidden="true" /> },
    { id: "/settlement", label: "Settlement", icon: <GitMerge size={17} aria-hidden="true" /> },
    { id: "/verify", label: "Verification", icon: <KeyRound size={17} aria-hidden="true" /> },
  ];

  const networkSelect = (
    <Select<"local" | "diana">
      id="network-mode"
      label="Network mode"
      hideLabel
      appearance="pill"
      value={mode === "loading" ? null : mode}
      placeholder="Detecting network…"
      onChange={(value) => void switchMode(value)}
      options={[
        { value: "diana", label: "QoreChain Diana" },
        { value: "local", label: "Local Devnet" },
      ]}
    />
  );

  const themeSelect = (
    <Select<ThemeMode>
      id="theme-mode"
      label="Theme"
      hideLabel
      appearance="pill"
      value={theme}
      onChange={setTheme}
      options={[
        { value: "system", label: "Theme: System" },
        { value: "light", label: "Theme: Light" },
        { value: "dark", label: "Theme: Dark" },
      ]}
    />
  );

  if (mode === "loading") {
    return (
      <AppShell
        brandName="Plinth"
        brandMark={<PlinthMark />}
        nav={navItems}
        active={route}
        onNavigate={navigate}
        topBar={
          <div className="topbar-row">
            <div className="topbar-meta">
              <span className="network-badge">CHAIN 9800</span>
            </div>
            <div className="topbar-controls">
              {networkSelect}
              {themeSelect}
            </div>
          </div>
        }
      >
        <h1 tabIndex={-1} data-page-title className="sr-only">
          Detecting network
        </h1>
        <p className="feedback" role="status">
          Detecting local devnet…
        </p>
      </AppShell>
    );
  }

  if (mode === "local" && !localConfig) {
    return (
      <AppShell
        brandName="Plinth"
        brandMark={<PlinthMark />}
        nav={navItems}
        active={route}
        onNavigate={navigate}
        topBar={
          <div className="topbar-row">
            <div className="topbar-meta">
              <span className="network-badge">LOCAL DEVNET · ANVIL 9800</span>
            </div>
            <div className="topbar-controls">
              {networkSelect}
              {themeSelect}
            </div>
          </div>
        }
      >
        <h1 tabIndex={-1} data-page-title className="sr-only">
          Local Devnet
        </h1>
        <EmptyState
          title="Local Devnet"
          description="Start the local launcher with `bun devnet` to connect."
          action={
            <Button variant="primary" onClick={() => void switchMode("local")}>
              Retry connection
            </Button>
          }
        />
      </AppShell>
    );
  }

  return (
    <Terminal
      key={mode}
      network={mode === "local" ? localConfig! : diana}
      local={mode === "local"}
      route={route}
      navigate={navigate}
      navItems={navItems}
      networkSelect={networkSelect}
      themeSelect={themeSelect}
    />
  );
}

function Terminal({
  network,
  local,
  route,
  navigate,
  navItems,
  networkSelect,
  themeSelect,
}: {
  network: Network;
  local: boolean;
  route: Route;
  navigate: (next: Route) => void;
  navItems: NavItem<Route>[];
  networkSelect: React.ReactNode;
  themeSelect: React.ReactNode;
}) {
  const [session, setSession] = useState<Session>();
  const [devAccount, setDevAccount] = useState(0);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState("");
  const [market, setMarket] = useState<{
    intents: PoolIntent[];
    batches: Batch[];
    status?: Status;
  }>({ intents: [], batches: [] });
  const [chainBatches, setChainBatches] = useState<ChainBatch[]>([]);
  const [events, setEvents] = useState<FeedEvent[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [solverError, setSolverError] = useState("");
  const [chainError, setChainError] = useState("");
  const [revision, setRevision] = useState(0);
  const [now, setNow] = useState(timeNow);
  const [selected, setSelected] = useState("");
  const [solveState, setSolveState] = useState(emptyState);
  const [submitted, setSubmitted] = useState<Hex>();
  const [confirmAction, setConfirmAction] = useState<
    { kind: "solve" } | { kind: "submit"; batch: Batch } | null
  >(null);
  const refreshMarket = useRef<() => void>(() => {});
  const refreshChain = useRef<() => void>(() => {});
  const client = useMemo(
    () => createPublicClient({ chain: chainFor(network, local), transport: http() }),
    [network, local],
  );
  const { solver, assets, settlement } = network;

  const refresh = useCallback(() => {
    refreshMarket.current();
    refreshChain.current();
    setRevision((value) => value + 1);
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNow(timeNow()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!solver) return;
    let active = true;
    let pending = false;
    let dirty = false;
    let socket: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      if (pending) {
        dirty = true;
        return;
      }
      pending = true;
      try {
        const [intents, batches, status] = await Promise.all([
          api<PoolIntent[]>(solver, "/intents"),
          api<Batch[]>(solver, "/batches"),
          api<Status>(solver, "/status"),
        ]);
        if (settlement && status.settlement.toLowerCase() !== settlement.toLowerCase())
          throw new Error("Solver targets a different settlement.");
        if (status.chainId !== 9800) throw new Error("Solver targets a different chain.");
        if (active) {
          setMarket((prior) => ({
            intents:
              JSON.stringify(prior.intents) === JSON.stringify(intents) ? prior.intents : intents,
            batches,
            status,
          }));
          setSolverError("");
        }
      } catch (failure) {
        if (active) setSolverError(errorText(failure));
      } finally {
        pending = false;
        if (active && dirty) {
          dirty = false;
          void load();
        }
      }
    }
    function stream() {
      try {
        const url = new URL(solver + "/ws", location.href);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        socket = new WebSocket(url);
      } catch (error) {
        setSolverError(errorText(error));
        return;
      }
      socket.onopen = () => {
        if (active) {
          setStreaming(true);
          void load();
        }
      };
      socket.onmessage = ({ data }) => {
        if (!active) return;
        try {
          const { type, data: item } = JSON.parse(data) as {
            type: string;
            data: { id: string; txHash?: string };
          };
          setEvents((prior) =>
            [
              { type, value: item.txHash ?? item.id, time: new Date().toISOString().slice(11, 19) },
              ...prior,
            ].slice(0, 20),
          );
          if (type === "batch.settled") {
            refreshChain.current();
            setRevision((value) => value + 1);
          }
          void load();
        } catch (error) {
          setSolverError(errorText(error));
        }
      };
      socket.onclose = () => {
        if (active) {
          setStreaming(false);
          retry = setTimeout(stream, 2500);
        }
      };
    }
    refreshMarket.current = () => void load();
    void load();
    stream();
    const timer = setInterval(() => void load(), 8000);
    return () => {
      active = false;
      clearInterval(timer);
      clearTimeout(retry);
      socket?.close();
      refreshMarket.current = () => {};
    };
  }, [solver, settlement]);

  useEffect(() => {
    if (!settlement) return;
    let active = true;
    let pending = false;
    let nextBlock = network.fromBlock ? BigInt(network.fromBlock) : undefined;
    async function load() {
      if (pending) return;
      pending = true;
      try {
        const tip = await client.getBlockNumber({ cacheTime: 0 });
        nextBlock ??= tip > 1000n ? tip - 1000n : 0n;
        const step = local ? 1000n : 5000n;
        while (active && nextBlock <= tip) {
          const end: bigint = nextBlock + step - 1n < tip ? nextBlock + step - 1n : tip;
          const logs = await client.getLogs({
            address: settlement,
            fromBlock: nextBlock,
            toBlock: end,
          });
          const parsed = parseEventLogs({
            abi: settlementAbi,
            eventName: ["BatchSettled", "BatchIntentFilled"],
            logs,
          });
          const found: ChainBatch[] = [];
          const staged = new Map<Hex, ChainFill[]>();
          for (const { eventName, args, transactionHash } of parsed) {
            if (!transactionHash) continue;
            if (eventName === "BatchIntentFilled") {
              const fills = staged.get(transactionHash) ?? [];
              fills.push({
                ...args,
                nonce: String(args.nonce),
                sellAmount: String(args.sellAmount),
                buyAmount: String(args.buyAmount),
                solverFee: String(args.solverFee),
              });
              staged.set(transactionHash, fills);
            } else {
              found.push({
                txHash: transactionHash,
                solver: args.solver,
                count: Number(args.intentCount),
                fills: staged.get(transactionHash) ?? [],
              });
              staged.delete(transactionHash);
            }
          }
          if (active && found.length) {
            setChainBatches((old) => [...found.reverse(), ...old]);
            setRevision((value) => value + 1);
          }
          nextBlock = end + 1n;
        }
        if (active) {
          setChainError("");
          setRevision((value) => value + 1);
        }
      } catch (failure) {
        if (active) setChainError(errorText(failure));
      } finally {
        pending = false;
      }
    }
    refreshChain.current = () => void load();
    void load();
    const timer = setInterval(() => void load(), 6500);
    return () => {
      active = false;
      clearInterval(timer);
      refreshChain.current = () => {};
    };
  }, [client, local, network.fromBlock, settlement]);

  async function connect() {
    setConnecting(true);
    setConnectError("");
    try {
      setSession(await connectWallet(network, local, devAccount));
    } catch (failure) {
      setConnectError(errorText(failure));
    } finally {
      setConnecting(false);
    }
  }

  async function nonceUsed(nonce: bigint) {
    if (!session || !settlement) throw new Error("Connect a wallet and configure Settlement.");
    return client.readContract({
      address: settlement,
      abi: settlementAbi,
      functionName: "nonceUsed",
      args: [session.address, nonce],
    });
  }

  async function sendBatch(batch: Batch) {
    if (!settlement || !session)
      throw new Error("Connect an EVM wallet to submit the built batch.");
    const wallet = await session.wallet();
    const [orders, signatures, fills] = batch.payload.args;
    const args = [
      orders.map(hydrate),
      signatures,
      fills.map((fill) => ({
        sellAmount: BigInt(fill.sellAmount),
        buyAmount: BigInt(fill.buyAmount),
        solverFee: BigInt(fill.solverFee),
      })),
    ] as const;
    const account = wallet.account ?? session.address;
    await client.simulateContract({
      account,
      address: settlement,
      abi: batchAbi,
      functionName: "settleBatch",
      args,
    });
    const hash = await wallet.writeContract({
      account,
      chain: wallet.chain,
      address: settlement,
      abi: batchAbi,
      functionName: "settleBatch",
      args,
    });
    setSubmitted(hash);
    const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval: 1000 });
    if (receipt.status !== "success" || receipt.transactionHash !== hash)
      throw new Error("Batch transaction reverted or was replaced.");
  }

  async function solve(existing?: Batch) {
    setSolveState({ ...emptyState, busy: true });
    setSubmitted(undefined);
    try {
      if (!solver || !settlement) throw new Error("Configure the solver and Settlement first.");
      if (solverError || !market.status) throw new Error("Wait for a verified solver connection.");
      const batch = existing ?? (await api<Batch | null>(solver, "/solve", {}));
      let message = batch ? `Batch ${batch.status}` : "No compatible batch found";
      if (batch?.status === "failed") throw new Error(batch.error ?? "Batch settlement failed.");
      if (batch?.status === "built" && market.status.dryRun && !local) {
        await sendBatch(batch);
        message = "Batch settled on-chain";
      }
      setSolveState({ ...emptyState, message });
    } catch (failure) {
      setSolveState({ ...emptyState, message: errorText(failure), error: true });
    } finally {
      refresh();
    }
  }

  const accountKey = session?.address ?? "disconnected";
  const panelProps = { network, client, session, local, revision };
  const canSolve = Boolean(
    solver &&
    settlement &&
    market.status &&
    !solverError &&
    (!market.status.dryRun || local || session),
  );
  const canSubmit = Boolean(market.status?.dryRun && session && !local);

  const banners = [
    ...(connectError ? [{ message: connectError }] : []),
    ...(solverError ? [{ message: `Solver · ${solverError}` }] : []),
    ...(chainError ? [{ message: `Chain · ${chainError}` }] : []),
  ];

  const topBar = (
    <div className="topbar-row">
      <div className="topbar-meta">
        <span className="network-badge">
          {local ? "LOCAL DEVNET · ANVIL 9800" : "DIANA TESTNET · 9800"}
        </span>
        {solver && (
          <span className="status-pill" role="status">
            <span className="status-dot" data-state={streaming ? "ok" : "off"} aria-hidden="true" />
            {streaming ? "Solver feed live" : "Connecting to solver feed"}
          </span>
        )}
        {settlement && (
          <span className="status-pill">
            Settlement <Account address={settlement} local={local} />
          </span>
        )}
      </div>

      <div className="topbar-controls">
        {networkSelect}
        {local && (
          <Select<number>
            id="dev-trader"
            label="Dev trader"
            hideLabel
            appearance="pill"
            value={devAccount}
            disabled={connecting}
            onChange={(value) => {
              setDevAccount(value);
              setSession(undefined);
            }}
            options={[
              { value: 0, label: "Dev trader A" },
              { value: 1, label: "Dev trader B" },
              { value: 2, label: "Dev trader C" },
            ]}
          />
        )}
        {session && (
          <span className="account-chip">
            <Account address={session.address} local={local} />
          </span>
        )}
        <Button
          variant={session ? "secondary" : "primary"}
          size="compact"
          shape="pill"
          disabled={connecting}
          onClick={() => (session ? setSession(undefined) : void connect())}
        >
          <Wallet size={15} aria-hidden="true" />
          {connecting
            ? "Connecting wallet…"
            : session
              ? "Disconnect wallet"
              : local
                ? "Connect dev wallet"
                : "Connect QoreX"}
        </Button>
        {themeSelect}
      </div>
    </div>
  );

  const ticketNode = (
    <Ticket
      key={accountKey}
      assets={assets}
      settlement={settlement}
      solverReady={Boolean(market.status && !solverError)}
      client={client}
      revision={revision}
      solver={solver}
      session={session}
      intents={market.intents}
      nonceUsed={nonceUsed}
      refresh={refresh}
    />
  );

  const escrowNode = (
    <Escrow key={`escrow-${accountKey}`} {...panelProps} nonceUsed={nonceUsed} refresh={refresh} />
  );

  const verifyNode = (
    <Verification
      key={`verify-${accountKey}`}
      {...panelProps}
      intents={market.intents}
      selected={selected}
      onSelect={setSelected}
    />
  );

  const marketProps = {
    intents: market.intents,
    batches: market.batches,
    chainBatches,
    assets,
    events,
    local,
    now,
    solve: () => setConfirmAction({ kind: "solve" }),
    solveState,
    hasSolver: Boolean(solver),
    hasSettlement: Boolean(settlement),
    canSolve,
    canSubmit,
    submitBatch: (batch: Batch) => setConfirmAction({ kind: "submit", batch }),
    onInspect: (id: string) => {
      setSelected(id);
      if (route === "/orders") navigate("/verify");
      else document.getElementById("verification")?.focus();
    },
  };

  return (
    <AppShell
      brandName="Plinth"
      brandMark={<PlinthMark />}
      nav={navItems}
      active={route}
      onNavigate={navigate}
      topBar={topBar}
      wide={route !== "/verify"}
      sidebarFooter={
        <a
          className="sidebar-link"
          href="https://github.com/antarktier/plinth/blob/main/app/README.md"
          target="_blank"
          rel="noreferrer"
        >
          Terminal documentation
        </a>
      }
    >
      <div className="section-stack">
        <div className="page-head">
          <div className="page-head-copy">
            <h1 tabIndex={-1} data-page-title>
              {routeTitles[route]}
            </h1>
            <p>
              CoW batch settlement with hybrid ML-DSA-87 verification ·{" "}
              {local ? "Anvil chain 9800" : "QoreChain Diana · Chain 9800"}
            </p>
          </div>
        </div>

        <ErrorBanner errors={banners} />

        {submitted && (
          <p className="banner" role="status">
            Wallet submission <Tx hash={submitted} local={local} />
          </p>
        )}

        {route === "/" && (
          <div className="terminal-columns">
            <div className="section-stack">
              {ticketNode}
              {escrowNode}
            </div>
            <div className="section-stack">
              <Market {...marketProps} view="all" />
              {verifyNode}
            </div>
          </div>
        )}

        {route === "/orders" && <Market {...marketProps} view="orders" />}

        {route === "/settlement" && <Market {...marketProps} view="settlement" />}

        {route === "/verify" && (
          <div className="section-stack">
            {escrowNode}
            {verifyNode}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction?.kind === "submit"
            ? "Settle batch with wallet"
            : "Settle matching orders now"
        }
        description="Confirmed fills cannot be reversed."
        confirmLabel={confirmAction?.kind === "submit" ? "Settle batch" : "Solve & settle"}
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => {
          const action = confirmAction;
          setConfirmAction(null);
          if (action?.kind === "submit") void solve(action.batch);
          else if (action?.kind === "solve") void solve();
        }}
      />
    </AppShell>
  );
}
