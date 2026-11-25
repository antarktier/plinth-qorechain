import { useId, useState } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import { GitMerge } from "lucide-react";
import type { Address, Hex } from "viem";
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
  const records = [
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
      .map((chain) => ({ id: chain.txHash, chain, batch: undefined })),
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

  return (
    <div className="market">
      {hasSolver && (
        <Pane title="Order book" id="pool">
          {!intents.length ? (
            <p className="empty">No orders yet. Submitted orders appear here.</p>
          ) : (
            <Tabs.Root value={status} onValueChange={setStatus}>
              <Tabs.List className="pool-tabs" aria-label="Intent status">
                {["all", "open", "matched", "settled", "expired"].map((item) => (
                  <Tabs.Trigger key={item} value={item}>
                    {item[0].toUpperCase() + item.slice(1)}
                  </Tabs.Trigger>
                ))}
              </Tabs.List>
              <Tabs.Content value={status}>
                <div className="filters">
                  <label htmlFor="market-pair">
                    Pair{" "}
                    <select id="market-pair" value={pair} onChange={(e) => setPair(e.target.value)}>
                      <option value="">All pairs</option>
                      {pairs.map((value) => (
                        <option key={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                  <label htmlFor="market-trader">
                    Trader address{" "}
                    <input
                      id="market-trader"
                      value={trader}
                      onChange={(e) => setTrader(e.target.value)}
                    />
                  </label>
                  {(pair || trader || status !== "all") && (
                    <button
                      type="button"
                      onClick={() => {
                        setPair("");
                        setTrader("");
                        setStatus("all");
                      }}
                    >
                      Clear filters
                    </button>
                  )}
                </div>
                {displayed.length ? (
                  <div
                    className="table-scroll order-scroll"
                    tabIndex={0}
                    role="region"
                    aria-label="Scrollable orders"
                  >
                    <table aria-label="Orders">
                      <thead>
                        <tr>
                          <th scope="col">Pair / trader</th>
                          <th scope="col">Sell size</th>
                          <th scope="col">Limit</th>
                          <th scope="col">Fee cap</th>
                          <th scope="col">Nonce</th>
                          <th scope="col">Expires</th>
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
                                  className="text-button pair"
                                  aria-label={`Inspect ${pairOf(entry)} order ${order.nonce} from ${short(order.trader)}`}
                                  onClick={() => onInspect(entry.id)}
                                >
                                  {pairOf(entry)}
                                </button>
                                <br />
                                <Account address={order.trader} local={local} />
                              </th>
                              <td>{units(order.sellAmount, sell)}</td>
                              <td>
                                {rate(
                                  exactUnits(order.minBuyAmount, buy),
                                  exactUnits(order.sellAmount, sell),
                                ) ?? "—"}
                              </td>
                              <td>{units(maxSolverFee, buy)}</td>
                              <td>{order.nonce}</td>
                              <td
                                title={new Date(
                                  Math.min(Number(order.deadline) * 1000, 8.64e15),
                                ).toUTCString()}
                              >
                                {seconds ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : "0s"}
                              </td>
                              <td>
                                <span
                                  className={`badge ${entry.status === "open" ? "accent" : ""}`}
                                >
                                  {entry.status[0].toUpperCase() + entry.status.slice(1)}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="empty" role="status">
                    No orders match these filters.
                  </p>
                )}
              </Tabs.Content>
            </Tabs.Root>
          )}
        </Pane>
      )}
      <Pane
        title="Batch settlement"
        end={
          hasSolver &&
          hasSettlement && (
            <button className="primary" disabled={solveState.busy || !canSolve} onClick={solve}>
              <GitMerge size={15} />
              Solve and settle batch
            </button>
          )
        }
        id="settlement"
      >
        {solveState.busy && (
          <p role="status" className="body">
            Solving and confirming batch…
          </p>
        )}
        {solveState.message && (
          <p className="feedback body" role={solveState.error ? "alert" : "status"}>
            {solveState.message}
          </p>
        )}
        {selected && (
          <div className="batch-tools">
            {records.length > 1 && (
              <label htmlFor="batch-record">
                Batch{" "}
                <select
                  id="batch-record"
                  value={selected.id}
                  onChange={(e) => setBatchId(e.target.value)}
                >
                  {records.map(({ id, batch, chain }) => (
                    <option key={id} value={id}>
                      {short(id)} · {chain ? "settled" : batch?.status}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <span>
              {selected.chain
                ? `${selected.chain.count} on-chain fills`
                : `${fills.length} proposed fills`}
            </span>
            {hash && <Tx hash={hash} local={local} />}
            {canSubmit && selected.batch?.status === "built" && !selected.chain && (
              <button
                className="compact"
                disabled={solveState.busy}
                onClick={() => submitBatch?.(selected.batch!)}
              >
                Settle batch with wallet
              </button>
            )}
          </div>
        )}
        {selected?.batch?.error && (
          <p className="feedback body" role="alert">
            {selected.batch.error}
          </p>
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
            <p className="empty">
              {!hasSettlement
                ? "Configure the settlement contract to inspect batches."
                : !hasSolver
                  ? "Configure a solver to settle orders here."
                  : canSolve
                    ? "No batches yet. Solve matching orders to see their fills."
                    : "A connected solver and any required wallet are needed to settle orders."}
            </p>
          )
        )}
      </Pane>
      {events.length > 0 && (
        <Pane title="Live activity">
          <ol className="feed" role="list" aria-label="Solver events" tabIndex={0}>
            {events.map((event, index) => (
              <li key={index}>
                <time>{event.time}</time>
                <strong>{eventNames[event.type] ?? event.type}</strong>
                <code>{short(event.value)}</code>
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
    <div className="ring-content">
      <figure>
        <figcaption>
          <span>Asset flow</span>
          <span>
            <i className="legend-debit" /> Debit <i className="legend-credit" /> Trader credit
          </span>
        </figcaption>
        <div
          className="graph-scroll"
          tabIndex={0}
          role="region"
          aria-label="Scrollable ring diagram"
        >
          <svg
            className="ring"
            role="img"
            aria-label="Directed settlement ring"
            viewBox={`0 0 560 ${51 * Math.max(tokenList.length, fills.length) + 10}`}
          >
            <defs>
              <marker id={marker} orient="auto" markerWidth="6" markerHeight="6" refX="5" refY="3">
                <path d="M0 0L6 3L0 6Z" fill="context-stroke" />
              </marker>
            </defs>
            {fills.map((fill, index) => {
              const y = traderY(index);
              const channel = 155 + (110 * (index + 1)) / (fills.length + 1);
              return (
                <g
                  key={index}
                  className={focus !== undefined && focus !== index ? "muted-edge" : ""}
                >
                  <path
                    className="edge"
                    d={`M370 ${y - 8} H${channel} V${tokenY(fill.sellToken) - 6} H110`}
                    markerEnd={`url(#${marker})`}
                  />
                  <path
                    className="edge credit"
                    d={`M110 ${tokenY(fill.buyToken) + 6} H${channel + 25} V${y + 8} H370`}
                    markerEnd={`url(#${marker})`}
                  />
                </g>
              );
            })}
            {tokenList.map((token) => (
              <g key={token}>
                <rect x="12" y={tokenY(token) - 16} width="98" height="32" />
                <text x="61" y={tokenY(token)}>
                  {name(token)}
                </text>
              </g>
            ))}
            {fills.map((fill, index) => (
              <g key={index} className={focus === index ? "selected-node" : ""}>
                <rect x="370" y={traderY(index) - 16} width="175" height="32" />
                <text x="457" y={traderY(index)}>
                  {short(fill.trader)} #{fill.nonce}
                </text>
              </g>
            ))}
          </svg>
        </div>
      </figure>
      <div
        className="table-scroll"
        tabIndex={0}
        role="region"
        aria-label="Scrollable conservation totals"
      >
        <table>
          <caption>Per-token conservation</caption>
          <thead>
            <tr>
              <th scope="col">Asset</th>
              <th scope="col">Debits</th>
              <th scope="col">Trader credits</th>
              <th scope="col">Solver fees</th>
              <th scope="col">Check</th>
            </tr>
          </thead>
          <tbody>
            {[...totals].map(([token, row]) => (
              <tr key={token}>
                <th scope="row">{name(token)}</th>
                <td>{units(row.debits, asset(token))}</td>
                <td>{units(row.credits, asset(token))}</td>
                <td>{units(row.fees, asset(token))}</td>
                <td>{row.debits === row.credits + row.fees ? "Balanced" : "Mismatch"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details>
        <summary>Trade fills and solver fees</summary>
        <div
          className="table-scroll"
          tabIndex={0}
          role="region"
          aria-label="Scrollable trade fills and solver fees"
        >
          <table aria-label="Trade fills and solver fees">
            <thead>
              <tr>
                <th scope="col">Trader / nonce</th>
                <th scope="col">Sold</th>
                <th scope="col">Credited</th>
                <th scope="col">Fee</th>
              </tr>
            </thead>
            <tbody>
              {fills.map((fill, index) => (
                <tr key={index}>
                  <td>
                    <Account address={fill.trader} local={local} />{" "}
                    <button
                      aria-pressed={focus === index}
                      onClick={() => setFocus(focus === index ? undefined : index)}
                    >
                      #{fill.nonce}
                    </button>
                  </td>
                  <td>
                    {units(fill.sellAmount, asset(fill.sellToken))} {name(fill.sellToken)}
                  </td>
                  <td>
                    {units(fill.buyAmount, asset(fill.buyToken))} {name(fill.buyToken)}
                  </td>
                  <td>{units(fill.solverFee, asset(fill.buyToken))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      {Boolean(transfers?.length) && (
        <details>
          <summary>Net escrow transfers</summary>
          <div
            className="table-scroll"
            tabIndex={0}
            role="region"
            aria-label="Scrollable net escrow transfers"
          >
            <table aria-label="Net escrow transfers">
              <thead>
                <tr>
                  <th scope="col">Account</th>
                  <th scope="col">Asset</th>
                  <th scope="col">Net change</th>
                </tr>
              </thead>
              <tbody>
                {transfers?.map((move) => (
                  <tr key={move.account + move.token}>
                    <td>
                      <Account address={move.account} local={local} />
                    </td>
                    <td>{name(move.token)}</td>
                    <td>{units(move.amount, asset(move.token))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}
