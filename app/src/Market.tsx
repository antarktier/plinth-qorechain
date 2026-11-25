import { useId, useState } from "react";
import { GitMerge } from "lucide-react";
import type { Address, Hex } from "viem";
import { Badge, Button, Disclosure, SearchBar, SegmentedTabs, Select } from "./components";
import type { Asset, Batch, Fill, PoolIntent } from "./protocol";
import { Account, exactUnits, Pane, rate, short, Tx, units } from "./ui";

export type ChainFill = Fill & {
  trader: Address;
  sellToken: Address;
  buyToken: Address;
  nonce: string;
};
export type ChainBatch = { txHash: Hex; solver: Address; count: number; fills: ChainFill[] };
export type FeedEvent = { type: string; value: string; time: string };

const eventNames: Record<string, string> = {
  "intent.accepted": "Order accepted",
  "intent.expired": "Order expired",
  "batch.built": "Batch prepared",
  "batch.submitted": "Batch submitted",
  "batch.settled": "Batch settled",
  "batch.failed": "Batch failed",
};

const statusLabels: Record<string, string> = {
  all: "All",
  open: "Open",
  matched: "Matched",
  settled: "Settled",
  expired: "Expired",
};

const fillId = (fill: Pick<ChainFill, "trader" | "nonce">) =>
  `${fill.trader.toLowerCase()}-${fill.nonce}`;

function matches(batch: Batch, chain: ChainBatch) {
  if (batch.txHash) return batch.txHash === chain.txHash;
  const filled = new Set(chain.fills.map(fillId));
  return (
    batch.payload.args[0].length === filled.size &&
    batch.payload.args[0].every(({ order }) => filled.has(fillId(order)))
  );
}

export function Market({
  intents,
  batches,
  chainBatches,
  assets,
  events,
  now,
  local,
  solve,
  onInspect,
  solveState,
  hasSolver = true,
  hasSettlement = true,
  canSolve = true,
  canSubmit,
  submitBatch,
  view = "all",
}: {
  intents: PoolIntent[];
  batches: Batch[];
  chainBatches: ChainBatch[];
  assets: Asset[];
  events: FeedEvent[];
  now: number;
  local: boolean;
  solve(this: void): void;
  onInspect(this: void, id: string): void;
  solveState: { busy: boolean; message: string; error: boolean };
  hasSolver?: boolean;
  hasSettlement?: boolean;
  canSolve?: boolean;
  canSubmit?: boolean;
  submitBatch?(this: void, batch: Batch): void;
  view?: "all" | "orders" | "settlement";
}) {
  const [status, setStatus] = useState("all");
  const [pair, setPair] = useState("");
  const [trader, setTrader] = useState("");
  const [batchId, setBatchId] = useState("");
  const asset = (address: Address) =>
    assets.find((item) => item.address.toLowerCase() === address.toLowerCase());
  const symbol = (address: Address) => asset(address)?.symbol ?? short(address);
  const pairOf = ({ intent: { order } }: PoolIntent) =>
    `${symbol(order.sellToken)} / ${symbol(order.buyToken)}`;
  const pairs = [...new Set(intents.map(pairOf))];
  const settled = new Set(chainBatches.flatMap(({ fills }) => fills.map(fillId)));
  const effective = intents.map<PoolIntent>((entry) =>
    settled.has(fillId(entry.intent.order)) ? { ...entry, status: "settled" } : entry,
  );
  const displayed = effective.filter(
    (entry) =>
      (status === "all" || entry.status === status) &&
      (!pair || pairOf(entry) === pair) &&
      entry.intent.order.trader.toLowerCase().includes(trader.trim().toLowerCase()),
  );
  type BatchRecord = { id: string; batch?: Batch; chain?: ChainBatch };
  const records: BatchRecord[] = [
    ...batches
      .slice()
      .reverse()
      .map((batch) => ({
        id: batch.id,
        batch,
        chain: chainBatches.find((item) => matches(batch, item)),
      })),
    ...chainBatches
      .filter((chain) => !batches.some((batch) => matches(batch, chain)))
      .map((chain) => ({ id: chain.txHash, chain })),
  ];
  const selected = records.find(({ id }) => id === batchId) ?? records[0];
  const fills: ChainFill[] =
    selected?.chain?.fills ??
    selected?.batch?.payload.args[0].map(({ order }, index) => ({
      ...order,
      ...selected.batch!.payload.args[2][index],
    })) ??
    [];
  const hash = selected?.chain?.txHash ?? selected?.batch?.txHash;

  const showOrders = view === "all" || view === "orders";
  const showSettlement = view === "all" || view === "settlement";

  return (
    <div className="section-stack">
      {showOrders && (hasSolver || view === "orders") && (
        <Pane title="Order book" id="pool">
          {!hasSolver ? (
            <p className="pane-empty">
              Configure a solver URL to inspect live orders, or open Settlement to view on-chain
              fills.
            </p>
          ) : !intents.length ? (
            <p className="pane-empty">No orders yet. Submitted orders appear here.</p>
          ) : (
            <>
              <div className="pool-tabs-wrap">
                <SegmentedTabs
                  label="Intent status"
                  value={status}
                  onChange={setStatus}
                  options={["all", "open", "matched", "settled", "expired"].map((item) => ({
                    value: item,
                    label: statusLabels[item],
                  }))}
                />
              </div>
              <div className="filters-bar">
                <Select
                  id="market-pair"
                  label="Pair"
                  value={pair}
                  onChange={setPair}
                  options={[
                    { value: "", label: "All pairs" },
                    ...pairs.map((value) => ({ value, label: value })),
                  ]}
                />
                <div className="search-wrap">
                  <label className="field-label" htmlFor="market-trader">
                    Trader address
                  </label>
                  <SearchBar
                    id="market-trader"
                    label="Trader address"
                    placeholder="Filter by trader address"
                    clearLabel="Clear trader filter"
                    value={trader}
                    onChange={setTrader}
                  />
                </div>
                {(pair || trader || status !== "all") && (
                  <Button
                    variant="secondary"
                    size="compact"
                    shape="control"
                    onClick={() => {
                      setPair("");
                      setTrader("");
                      setStatus("all");
                    }}
                  >
                    Clear filters
                  </Button>
                )}
              </div>
              {displayed.length ? (
                <div
                  className="table-scroll"
                  tabIndex={0}
                  role="region"
                  aria-label="Scrollable orders"
                >
                  <table className="data-table" aria-label="Orders">
                    <thead>
                      <tr>
                        <th scope="col">Pair / trader</th>
                        <th scope="col" className="num">
                          Sell size
                        </th>
                        <th scope="col" className="num">
                          Limit
                        </th>
                        <th scope="col" className="num">
                          Fee cap
                        </th>
                        <th scope="col" className="num">
                          Nonce
                        </th>
                        <th scope="col" className="num">
                          Expires
                        </th>
                        <th scope="col">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {displayed.map((entry) => {
                        const { order, maxSolverFee } = entry.intent;
                        const sell = asset(order.sellToken);
                        const buy = asset(order.buyToken);
                        const seconds = Math.max(0, Number(order.deadline) - now);
                        return (
                          <tr key={entry.id}>
                            <th scope="row">
                              <button
                                type="button"
                                className="pair-link-btn"
                                aria-label={`Inspect ${pairOf(entry)} order ${order.nonce} from ${short(order.trader)}`}
                                onClick={() => onInspect(entry.id)}
                              >
                                {pairOf(entry)}
                              </button>
                              <span className="mono-sub">
                                <Account address={order.trader} local={local} />
                              </span>
                            </th>
                            <td className="num">{units(order.sellAmount, sell)}</td>
                            <td className="num">
                              {rate(
                                exactUnits(order.minBuyAmount, buy),
                                exactUnits(order.sellAmount, sell),
                              ) ?? "—"}
                            </td>
                            <td className="num">{units(maxSolverFee, buy)}</td>
                            <td className="num mono">{order.nonce}</td>
                            <td
                              className="num mono"
                              title={new Date(
                                Math.min(Number(order.deadline) * 1000, 8.64e15),
                              ).toUTCString()}
                            >
                              {seconds ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : "0s"}
                            </td>
                            <td>
                              <Badge tone={entry.status === "open" ? "accent" : "neutral"}>
                                {entry.status[0].toUpperCase() + entry.status.slice(1)}
                              </Badge>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="pane-empty" role="status">
                  No orders match these filters.
                </p>
              )}
            </>
          )}
        </Pane>
      )}

      {showSettlement && (
        <Pane
          title="Batch settlement"
          end={
            hasSolver &&
            hasSettlement && (
              <Button
                variant="primary"
                size="compact"
                disabled={solveState.busy || !canSolve}
                onClick={solve}
              >
                <GitMerge size={15} aria-hidden="true" />
                Solve and settle batch
              </Button>
            )
          }
          id="settlement"
        >
          {(solveState.busy || solveState.message || selected) && (
            <div className="pane-body">
              {solveState.busy && (
                <p role="status" className="feedback">
                  Solving and confirming batch…
                </p>
              )}
              {solveState.message && (
                <p
                  className={solveState.error ? "feedback error" : "feedback success"}
                  role={solveState.error ? "alert" : "status"}
                >
                  {solveState.message}
                </p>
              )}
              {selected && (
                <div className="batch-tools">
                  {records.length > 1 && (
                    <Select
                      id="batch-record"
                      label="Batch"
                      value={selected.id}
                      onChange={setBatchId}
                      options={records.map(({ id, batch, chain }) => ({
                        value: id,
                        label: (
                          <>
                            <code>{short(id)}</code> · {chain ? "settled" : batch?.status}
                          </>
                        ),
                      }))}
                    />
                  )}
                  <div className="batch-meta">
                    <span>
                      {selected.chain
                        ? `${selected.chain.count} on-chain fills`
                        : `${fills.length} proposed fills`}
                    </span>
                    {hash && <Tx hash={hash} local={local} />}
                  </div>
                  {canSubmit && selected.batch?.status === "built" && !selected.chain && (
                    <Button
                      variant="secondary"
                      size="compact"
                      shape="control"
                      disabled={solveState.busy}
                      onClick={() => submitBatch?.(selected.batch!)}
                    >
                      Settle batch with wallet
                    </Button>
                  )}
                </div>
              )}
              {selected?.batch?.error && (
                <p className="feedback error" role="alert">
                  {selected.batch.error}
                </p>
              )}
            </div>
          )}
          {fills.length ? (
            <Ring
              key={selected?.id}
              fills={fills}
              asset={asset}
              local={local}
              solver={selected?.chain?.solver}
              netTransfers={selected?.batch?.payload.netTransfers}
            />
          ) : (
            !selected && (
              <p className="pane-empty">
                {!hasSettlement
                  ? "Configure the settlement contract to inspect batches."
                  : !hasSolver
                    ? "No settled batches scanned from this block window yet."
                    : canSolve
                      ? "No batches yet. Solve matching orders to see their fills."
                      : "A connected solver and any required wallet are needed to settle orders."}
              </p>
            )
          )}
        </Pane>
      )}

      {showOrders && events.length > 0 && (
        <Pane title="Live activity">
          <ol className="feed-list" aria-label="Solver events" tabIndex={0}>
            {events.map((event, index) => (
              <li key={index}>
                <time>{event.time}</time>
                <strong>{eventNames[event.type] ?? event.type}</strong>
                <code className="mono">{short(event.value)}</code>
              </li>
            ))}
          </ol>
        </Pane>
      )}
    </div>
  );
}

export function Ring({
  fills,
  asset,
  local,
  netTransfers,
  solver,
}: {
  fills: ChainFill[];
  asset(this: void, address: Address): Asset | undefined;
  local: boolean;
  solver?: Address;
  netTransfers?: Batch["payload"]["netTransfers"];
}) {
  const marker = useId();
  const [focus, setFocus] = useState<number>();
  const tokenList = [
    ...new Set(
      fills.flatMap((fill) => [fill.sellToken.toLowerCase(), fill.buyToken.toLowerCase()]),
    ),
  ] as Address[];
  const totals = new Map(tokenList.map((token) => [token, { debits: 0n, credits: 0n, fees: 0n }]));
  for (const fill of fills) {
    totals.get(fill.sellToken.toLowerCase() as Address)!.debits += BigInt(fill.sellAmount);
    const receive = totals.get(fill.buyToken.toLowerCase() as Address)!;
    receive.credits += BigInt(fill.buyAmount);
    receive.fees += BigInt(fill.solverFee);
  }
  const confirmedTransfers = new Map<
    string,
    { account: Address; token: Address; amount: bigint }
  >();
  function move(account: Address, token: Address, amount: bigint) {
    const key = account.toLowerCase() + token.toLowerCase();
    confirmedTransfers.set(key, {
      account,
      token,
      amount: (confirmedTransfers.get(key)?.amount ?? 0n) + amount,
    });
  }
  if (solver)
    for (const fill of fills) {
      move(fill.trader, fill.sellToken, -BigInt(fill.sellAmount));
      move(fill.trader, fill.buyToken, BigInt(fill.buyAmount));
      move(solver, fill.buyToken, BigInt(fill.solverFee));
    }
  const transfers = solver
    ? [...confirmedTransfers.values()].filter(({ amount }) => amount !== 0n)
    : netTransfers;
  const tokenY = (token: string) => 30 + 51 * tokenList.indexOf(token.toLowerCase() as Address);
  const traderY = (index: number) => 30 + 51 * index;
  const name = (token: Address) => asset(token)?.symbol ?? short(token);

  return (
    <div className="section-stack">
      <div className="pane-body">
        <figure className="ring-figure">
          <figcaption>
            <span>Asset flow</span>
            <span className="ring-legend">
              <span>
                <i style={{ background: "var(--ink)" }} aria-hidden="true" />
                Debit
              </span>
              <span>
                <i style={{ background: "var(--accent)" }} aria-hidden="true" />
                Trader credit
              </span>
            </span>
          </figcaption>
          <div
            className="ring-scroll"
            tabIndex={0}
            role="region"
            aria-label="Scrollable ring diagram"
          >
            <svg
              className="ring-svg"
              role="img"
              aria-label="Directed settlement ring"
              viewBox={`0 0 590 ${51 * Math.max(tokenList.length, fills.length) + 10}`}
            >
              <defs>
                <marker
                  id={marker}
                  orient="auto"
                  markerWidth="6"
                  markerHeight="6"
                  refX="5"
                  refY="3"
                >
                  <path d="M0 0L6 3L0 6Z" fill="context-stroke" />
                </marker>
              </defs>
              {fills.map((fill, index) => {
                const y = traderY(index);
                const channel = 155 + (110 * (index + 1)) / (fills.length + 1);
                return (
                  <g
                    key={index}
                    className={focus !== undefined && focus !== index ? "ring-dim" : undefined}
                  >
                    <path
                      className="ring-debit"
                      d={`M356 ${y - 8} H${channel} V${tokenY(fill.sellToken) - 6} H110`}
                      markerEnd={`url(#${marker})`}
                    />
                    <path
                      className="ring-credit"
                      d={`M110 ${tokenY(fill.buyToken) + 6} H${channel + 25} V${y + 8} H356`}
                      markerEnd={`url(#${marker})`}
                    />
                  </g>
                );
              })}
              {tokenList.map((token) => (
                <g key={token}>
                  <rect
                    className="ring-node"
                    x="12"
                    y={tokenY(token) - 16}
                    width="98"
                    height="32"
                    rx="6"
                  />
                  <text
                    className="ring-label"
                    x="61"
                    y={tokenY(token)}
                    textAnchor="middle"
                    dominantBaseline="central"
                  >
                    {name(token)}
                  </text>
                </g>
              ))}
              {fills.map((fill, index) => {
                const nonceLabel =
                  fill.nonce.length > 8
                    ? `${fill.nonce.slice(0, 4)}…${fill.nonce.slice(-3)}`
                    : fill.nonce;
                return (
                  <g key={index}>
                    <title>{`${fill.trader} #${fill.nonce}`}</title>
                    <rect
                      className={focus === index ? "ring-node focused" : "ring-node"}
                      x="356"
                      y={traderY(index) - 16}
                      width="222"
                      height="32"
                      rx="6"
                    />
                    <text
                      className="ring-label"
                      x="467"
                      y={traderY(index)}
                      textAnchor="middle"
                      dominantBaseline="central"
                    >
                      {short(fill.trader)} #{nonceLabel}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        </figure>
      </div>
      <div
        className="table-scroll"
        tabIndex={0}
        role="region"
        aria-label="Scrollable conservation totals"
      >
        <table className="data-table">
          <caption className="sub-heading" style={{ textAlign: "left", paddingBottom: 6 }}>
            Per-token conservation
          </caption>
          <thead>
            <tr>
              <th scope="col">Asset</th>
              <th scope="col" className="num">
                Debits
              </th>
              <th scope="col" className="num">
                Trader credits
              </th>
              <th scope="col" className="num">
                Solver fees
              </th>
              <th scope="col">Check</th>
            </tr>
          </thead>
          <tbody>
            {[...totals].map(([token, row]) => (
              <tr key={token}>
                <th scope="row">{name(token)}</th>
                <td className="num">{units(row.debits, asset(token))}</td>
                <td className="num">{units(row.credits, asset(token))}</td>
                <td className="num">{units(row.fees, asset(token))}</td>
                <td>{row.debits === row.credits + row.fees ? "Balanced" : "Mismatch"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Disclosure summary="Trade fills and solver fees">
        <div
          className="table-scroll"
          tabIndex={0}
          role="region"
          aria-label="Scrollable trade fills and solver fees"
        >
          <table className="data-table" aria-label="Trade fills and solver fees">
            <thead>
              <tr>
                <th scope="col">Trader / nonce</th>
                <th scope="col" className="num">
                  Sold
                </th>
                <th scope="col" className="num">
                  Credited
                </th>
                <th scope="col" className="num">
                  Fee
                </th>
              </tr>
            </thead>
            <tbody>
              {fills.map((fill, index) => (
                <tr key={index}>
                  <td>
                    <Account address={fill.trader} local={local} />{" "}
                    <button
                      type="button"
                      className="pair-link-btn"
                      aria-pressed={focus === index}
                      onClick={() => setFocus(focus === index ? undefined : index)}
                    >
                      #{fill.nonce}
                    </button>
                  </td>
                  <td className="num">
                    {units(fill.sellAmount, asset(fill.sellToken))} {name(fill.sellToken)}
                  </td>
                  <td className="num">
                    {units(fill.buyAmount, asset(fill.buyToken))} {name(fill.buyToken)}
                  </td>
                  <td className="num">{units(fill.solverFee, asset(fill.buyToken))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Disclosure>
      {Boolean(transfers?.length) && (
        <Disclosure summary="Net escrow transfers">
          <div
            className="table-scroll"
            tabIndex={0}
            role="region"
            aria-label="Scrollable net escrow transfers"
          >
            <table className="data-table" aria-label="Net escrow transfers">
              <thead>
                <tr>
                  <th scope="col">Account</th>
                  <th scope="col">Asset</th>
                  <th scope="col" className="num">
                    Net change
                  </th>
                </tr>
              </thead>
              <tbody>
                {transfers?.map((move) => (
                  <tr key={move.account + move.token}>
                    <td>
                      <Account address={move.account} local={local} />
                    </td>
                    <td>{name(move.token)}</td>
                    <td className="num">{units(move.amount, asset(move.token))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Disclosure>
      )}
    </div>
  );
}
