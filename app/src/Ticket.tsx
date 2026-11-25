import { useEffect, useId, useState, type FormEvent } from "react";
import { ArrowDownUp, ArrowRight, Crosshair } from "lucide-react";
import { maxUint256, parseUnits, type Address } from "viem";
import { api, hydrate, type Asset, type Draft, type Fill, type PoolIntent } from "./protocol";
import { errorText, Pane, rate, short, timeNow, units } from "./ui";
import type { Session } from "./wallet";

const uint64Max = (1n << 64n) - 1n;
export function amount(value: string, decimals: number) {
  if (!/^\d+(\.\d+)?$/.test(value) || (value.split(".")[1]?.length ?? 0) > decimals)
    throw new Error("Enter a valid amount within token precision.");
  const parsed = parseUnits(value, decimals);
  if (parsed > maxUint256) throw new Error("Amount is out of range.");
  return parsed;
}
export function validateTicket(
  sell: Asset,
  buy: Asset,
  sellText: string,
  buyText: string,
  feeText: string,
  nonce: string,
  deadline: string,
) {
  if (sell.address === buy.address) throw new Error("Choose two different assets.");
  const sellAmount = amount(sellText, sell.decimals);
  const minBuyAmount = amount(buyText, buy.decimals);
  const maxSolverFee = amount(feeText, buy.decimals);
  if (!sellAmount || !minBuyAmount)
    throw new Error("Sell and minimum buy amounts must be positive.");
  if (!/^\d+$/.test(nonce) || BigInt(nonce) > uint64Max)
    throw new Error("Enter a valid uint64 nonce.");
  if (!/^\d+$/.test(deadline) || BigInt(deadline) > uint64Max || BigInt(deadline) <= timeNow())
    throw new Error("Deadline must be a future Unix timestamp.");
  return {
    sellAmount: String(sellAmount),
    minBuyAmount: String(minBuyAmount),
    maxSolverFee: String(maxSolverFee),
  };
}

type Props = {
  assets: Asset[];
  settlement?: Address;
  solver: string;
  session?: Session;
  intents: PoolIntent[];
  nonceUsed(this: void, nonce: bigint): Promise<boolean>;
  refresh(this: void): void;
};
export function Ticket({
  assets,
  settlement,
  solver,
  session,
  intents,
  nonceUsed,
  refresh,
}: Props) {
  const [sellIndex, setSell] = useState(0);
  const [buyIndex, setBuy] = useState(1);
  const [sellText, setSellText] = useState("");
  const [buyText, setBuyText] = useState("");
  const [fee, setFee] = useState("0");
  const [duration, setDuration] = useState("900");
  const [custom, setCustom] = useState("");
  const nonceId = useId();
  const [nonce, setNonce] = useState("0");
  const [quote, setQuote] = useState<{ key: string; fill?: Fill | null; error?: string }>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sell = assets[sellIndex] ?? assets[0];
  const buy = assets[buyIndex] ?? assets[0];

  function draft(): Draft {
    const deadline = duration === "custom" ? custom : String(timeNow() + Number(duration));
    const { maxSolverFee, ...amounts } = validateTicket(
      sell,
      buy,
      sellText,
      buyText,
      fee,
      nonce,
      deadline,
    );
    if (!settlement || !session) throw new Error("Connect a trader and configure Settlement.");
    return {
      order: {
        ...amounts,
        trader: session.address,
        sellToken: sell.address,
        buyToken: buy.address,
        deadline: String(BigInt(deadline)),
        nonce: String(BigInt(nonce)),
        settlement,
        chainId: "9800",
      },
      maxSolverFee,
    };
  }
  const key = JSON.stringify([
    sellIndex,
    buyIndex,
    sellText,
    buyText,
    fee,
    duration,
    custom,
    nonce,
    settlement,
    session?.address,
  ]);
  const inPool = intents.some(
    ({ intent: { order } }) =>
      order.trader.toLowerCase() === session?.address.toLowerCase() &&
      /^\d+$/.test(nonce) &&
      BigInt(order.nonce) === BigInt(nonce),
  );
  useEffect(() => {
    if (inPool) return;
    let order: Draft;
    try {
      order = draft();
    } catch {
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      void api<{ fill: Fill | null }>(solver, "/quote", order).then(
        ({ fill }) => {
          if (active) setQuote({ key, fill });
        },
        (failure) => {
          if (active) setQuote({ key, error: errorText(failure) });
        },
      );
    }, 450);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key, solver, intents, inPool]);

  async function suggest() {
    if (!session) return;
    setBusy(true);
    setError("");
    try {
      const taken = new Set(
        intents
          .filter(
            ({ intent }) => intent.order.trader.toLowerCase() === session.address.toLowerCase(),
          )
          .map(({ intent }) => intent.order.nonce),
      );
      for (let candidate = 0n; candidate <= uint64Max; candidate++) {
        if (!taken.has(String(candidate)) && !(await nonceUsed(candidate))) {
          setNonce(String(candidate));
          return;
        }
      }
      throw new Error("No unused nonce available.");
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (inPool) throw new Error("Nonce already in the pool. Suggest an unused nonce.");
      const order = draft();
      const value = hydrate(order);
      if (await nonceUsed(value.order.nonce))
        throw new Error("Nonce already used on-chain. Suggest an unused nonce.");
      const signature = await session!.sign(value);
      await api(solver, "/intents", { intent: order, signature });
      setMessage(`Intent #${nonce} accepted`);
      refresh();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  const shownQuote = !inPool && quote?.key === key ? quote : undefined;
  const fill = shownQuote?.fill;
  return (
    <Pane title="Intent ticket" end={<span className="badge accent">V2</span>}>
      <form className="ticket body" onSubmit={submit}>
        <div className="field-pair">
          <label>
            Sell asset
            <select value={sellIndex} onChange={(e) => setSell(Number(e.target.value))}>
              {assets.map((a, i) => (
                <option value={i} key={a.address}>
                  {a.symbol}
                </option>
              ))}
            </select>
          </label>
          <button
            className="swap"
            type="button"
            aria-label="Swap sell and buy assets"
            onClick={() => {
              setSell(buyIndex);
              setBuy(sellIndex);
              setSellText(buyText);
              setBuyText(sellText);
            }}
          >
            <ArrowDownUp size={14} />
          </button>
          <label>
            Buy asset
            <select value={buyIndex} onChange={(e) => setBuy(Number(e.target.value))}>
              {assets.map((a, i) => (
                <option value={i} key={a.address}>
                  {a.symbol}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="two">
          <label>
            Sell amount
            <input
              inputMode="decimal"
              placeholder="0.00"
              value={sellText}
              onChange={(e) => setSellText(e.target.value)}
            />
          </label>
          <label>
            Minimum buy
            <input
              inputMode="decimal"
              placeholder="0.00"
              value={buyText}
              onChange={(e) => setBuyText(e.target.value)}
            />
          </label>
        </div>
        <dl className="readouts">
          <div>
            <dt>Limit price</dt>
            <dd>
              {rate(buyText, sellText)} {buy.symbol}/{sell.symbol}
            </dd>
          </div>
          <div>
            <dt>Inverse rate</dt>
            <dd>
              {rate(sellText, buyText)} {sell.symbol}/{buy.symbol}
            </dd>
          </div>
        </dl>
        <label>
          Deadline
          <select value={duration} onChange={(e) => setDuration(e.target.value)}>
            <option value="300">5 minutes</option>
            <option value="900">15 minutes</option>
            <option value="3600">1 hour</option>
            <option value="86400">24 hours</option>
            <option value="custom">Custom Unix timestamp</option>
          </select>
        </label>
        {duration === "custom" && (
          <label>
            Unix timestamp
            <input inputMode="numeric" value={custom} onChange={(e) => setCustom(e.target.value)} />
          </label>
        )}
        <div className="two">
          <div className="field">
            <label htmlFor={nonceId}>Nonce</label>
            <div className="input-action">
              <input
                id={nonceId}
                inputMode="numeric"
                value={nonce}
                onChange={(e) => setNonce(e.target.value)}
              />
              <button
                type="button"
                disabled={busy || !session || !settlement}
                title="Suggest unused nonce"
                aria-label="Suggest unused nonce"
                onClick={() => void suggest()}
              >
                <Crosshair size={14} />
              </button>
            </div>
          </div>
          <label>
            Max solver fee ({buy.symbol})
            <input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} />
          </label>
        </div>
        <dl className="readouts domain">
          <div>
            <dt>Settlement</dt>
            <dd title={settlement}>{settlement ? short(settlement) : "Unconfigured"}</dd>
          </div>
          <div>
            <dt>Chain ID</dt>
            <dd>9800</dd>
          </div>
        </dl>
        <div className="quote" aria-live="polite">
          <h3>Solver quote</h3>
          <p>
            {shownQuote?.error ??
              (inPool
                ? "Nonce already in the pool"
                : fill
                  ? "Estimated match"
                  : fill === null
                    ? "No compatible fill in the pool"
                    : "Enter amounts to preview a live fill.")}
          </p>
          {fill && (
            <dl className="readouts">
              <div>
                <dt>Matched sell</dt>
                <dd>
                  {units(fill.sellAmount, sell)} {sell.symbol}
                </dd>
              </div>
              <div>
                <dt>Expected output</dt>
                <dd>
                  {units(fill.buyAmount, buy)} {buy.symbol}
                </dd>
              </div>
              <div>
                <dt>Suggested fee</dt>
                <dd>
                  {units(fill.solverFee, buy)} {buy.symbol}
                </dd>
              </div>
            </dl>
          )}
        </div>
        <button className="primary" disabled={busy || inPool || !session || !settlement}>
          {busy ? "Working…" : "Sign & submit intent"}
          <ArrowRight size={15} />
        </button>
        {error && (
          <p role="alert" className="feedback">
            {error}
          </p>
        )}
        {message && (
          <p role="status" className="feedback">
            {message}
          </p>
        )}
      </form>
    </Pane>
  );
}
