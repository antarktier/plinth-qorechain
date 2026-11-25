import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { batchAbi } from "@plinth/intent";
import { Wallet } from "lucide-react";
import { createPublicClient, getAddress, http, parseEventLogs, type Hex } from "viem";
import { Escrow, Verification } from "./AccountPanels";
import { Market, type ChainBatch, type ChainFill, type FeedEvent } from "./Market";
import {
  api,
  chainFor,
  QOR,
  hydrate,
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
const emptyState = { busy: false, message: "", error: false };

export function App() {
  const [localConfig, setLocalConfig] = useState<Network>();
  const [mode, setMode] = useState<"diana" | "local" | "loading">("loading");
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
            setMode((mode) => (mode === "loading" ? "local" : mode));
          }
        },
        () => {
          if (active) setMode((mode) => (mode === "loading" ? "diana" : mode));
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
  const header = (wallet?: ReactNode) => (
    <header className="masthead">
      <div className="brand">
        <svg aria-hidden="true" viewBox="0 0 42 32" width="42" height="32">
          <path fill="var(--ink)" d="M1 4h40v8H1zM5 26h32v4H5z" />
          <path fill="var(--accent)" d="M13 12h16v14H13z" />
        </svg>
        <strong>Plinth</strong>
      </div>
      <label className="network-control" htmlFor="network-mode">
        <span className="sr-only">Network mode</span>
        <select
          id="network-mode"
          value={mode}
          onChange={(e) => void switchMode(e.target.value as "local" | "diana")}
        >
          {mode === "loading" && (
            <option value="loading" disabled>
              Detecting network…
            </option>
          )}
          <option value="diana">QoreChain Diana</option>
          <option value="local">Local Devnet</option>
        </select>
      </label>
      {wallet}
    </header>
  );

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to main content
      </a>
      {mode === "loading" ? (
        <>
          {header()}
          <main id="main" className="shell" tabIndex={-1}>
            <p role="status">Detecting local devnet…</p>
          </main>
        </>
      ) : mode === "local" && !localConfig ? (
        <>
          {header()}
          <main id="main" className="shell" tabIndex={-1}>
            <h1>Local Devnet</h1>
            <p>
              Start the local launcher with <code>bun devnet</code> to connect.
            </p>
            <button onClick={() => void switchMode("local")}>Retry connection</button>
          </main>
        </>
      ) : (
        <Terminal
          key={mode}
          header={header}
          network={mode === "local" ? localConfig! : diana}
          local={mode === "local"}
        />
      )}
    </>
  );
}

function Terminal({
  network,
  local,
  header,
}: {
  network: Network;
  local: boolean;
  header: (wallet: ReactNode) => ReactNode;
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
  const refreshMarket = useRef<() => void>(() => {});
  const refreshChain = useRef<() => void>(() => {});
  const client = useMemo(
    () => createPublicClient({ chain: chainFor(network, local), transport: http() }),
    [network, local],
  );
  const { solver, assets, settlement } = network;

  function refresh() {
    refreshMarket.current();
    refreshChain.current();
    setRevision((value) => value + 1);
  }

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
        while (active && nextBlock <= tip) {
          const end: bigint = nextBlock + 999n < tip ? nextBlock + 999n : tip;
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
  }, [client, network.fromBlock, settlement]);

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
  return (
    <>
      {header(
        <div className="connect">
          {local && (
            <label htmlFor="dev-trader">
              <span className="sr-only">Dev trader</span>
              <select
                id="dev-trader"
                value={devAccount}
                disabled={connecting}
                onChange={(e) => {
                  setDevAccount(Number(e.target.value));
                  setSession(undefined);
                }}
              >
                <option value={0}>Dev trader A</option>
                <option value={1}>Dev trader B</option>
                <option value={2}>Dev trader C</option>
              </select>
            </label>
          )}
          <button
            className={session ? "" : "primary"}
            disabled={connecting}
            onClick={() => (session ? setSession(undefined) : void connect())}
          >
            <Wallet size={16} />
            {connecting
              ? "Connecting wallet…"
              : session
                ? "Disconnect wallet"
                : local
                  ? "Connect dev wallet"
                  : "Connect QoreX"}
          </button>
          {session && <Account address={session.address} local={local} />}
        </div>,
      )}
      <main id="main" className="shell" tabIndex={-1}>
        <div className="page-head">
          <div>
            <h1>Trading terminal</h1>
            <p className="network-tag">{local ? "Anvil · Chain 9800" : "Chain 9800"}</p>
          </div>
          <nav aria-label="Terminal sections">
            <a href="#ticket">Trade</a>
            <a href="#escrow">Escrow</a>
            {solver && <a href="#pool">Order book</a>}
            <a href="#settlement">Settlement</a>
            <a href="#verification">PQC verification</a>
          </nav>
        </div>
        {connectError && (
          <p role="alert" className="notice">
            {connectError}
          </p>
        )}
        {(solver || settlement) && (
          <div className="rail">
            {solver && (
              <p role="status">
                <i className={streaming ? "live-dot active" : "live-dot"} />{" "}
                {streaming ? "Solver feed live" : "Connecting to solver feed"}
              </p>
            )}
            {settlement && (
              <p>
                Settlement <Account address={settlement} local={local} />
              </p>
            )}
          </div>
        )}
        {solverError && (
          <p className="notice" role="alert">
            Solver · {solverError}
          </p>
        )}
        {chainError && (
          <p className="notice" role="alert">
            Chain · {chainError}
          </p>
        )}
        {submitted && (
          <p className="notice">
            Wallet submission <Tx hash={submitted} local={local} />
          </p>
        )}
        <div className="terminal-grid">
          <div className="trade-column">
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
            <Escrow
              key={`escrow-${accountKey}`}
              {...panelProps}
              nonceUsed={nonceUsed}
              refresh={refresh}
            />
          </div>
          <div className="market-column">
            <Market
              intents={market.intents}
              batches={market.batches}
              chainBatches={chainBatches}
              assets={assets}
              events={events}
              local={local}
              now={now}
              solve={() => {
                if (
                  window.confirm("Settle matching orders now? Confirmed fills cannot be reversed.")
                )
                  void solve();
              }}
              solveState={solveState}
              hasSolver={Boolean(solver)}
              hasSettlement={Boolean(settlement)}
              canSolve={Boolean(
                solver &&
                settlement &&
                market.status &&
                !solverError &&
                (!market.status.dryRun || local || session),
              )}
              canSubmit={Boolean(market.status?.dryRun && session && !local)}
              submitBatch={(batch) => {
                if (window.confirm("Settle this batch? Confirmed fills cannot be reversed."))
                  void solve(batch);
              }}
              onInspect={(id) => {
                setSelected(id);
                document.getElementById("verification")?.focus();
              }}
            />
            <Verification
              key={`verify-${accountKey}`}
              {...panelProps}
              intents={market.intents}
              selected={selected}
              onSelect={setSelected}
            />
          </div>
        </div>
      </main>
      <footer className="shell">
        <a href="https://github.com/antarktier/plinth/blob/main/app/README.md">
          Terminal documentation
        </a>
      </footer>
    </>
  );
}
