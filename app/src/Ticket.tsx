import { useEffect, useId, useState, type FormEvent } from "react";
import { ArrowDownUp, ArrowRight } from "lucide-react";
import { maxUint256, parseUnits, type PublicClient, type Address } from "viem";
import { Button, Select } from "./components";
import {
  api,
  hydrate,
  settlementAbi,
  type Asset,
  type Draft,
  type Fill,
  type PoolIntent,
} from "./protocol";
import { errorText, Pane, rate, timeNow, units } from "./ui";
import type { Session } from "./wallet";

const uint64Max = (1n << 64n) - 1n;

export function amount(value: string, decimals: number) {
  if (!/^\d+(\.\d+)?$/.test(value) || (value.split(".")[1]?.length ?? 0) > decimals)
    throw new Error("Enter a valid amount within token precision.");
  const parsed = parseUnits(value, decimals);
  if (parsed > maxUint256) throw new Error("Amount is out of range.");
  return parsed;
}

class TicketError extends Error {
  constructor(
    message: string,
    readonly field: string,
  ) {
    super(message);
  }
}

function ticketAmount(
  value: string,
  asset: Asset,
  field: string,
  label: string,
  allowZero = false,
) {
  try {
    const quantity = amount(value, asset.decimals);
    if (!quantity && !allowZero) throw new Error("Use an amount greater than zero.");
    return quantity;
  } catch (failure) {
    throw new TicketError(`${label}: ${errorText(failure)}`, field);
  }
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
  if (sell.address === buy.address)
    throw new TicketError("Choose two different assets.", "buy-asset");
  const sellAmount = ticketAmount(sellText, sell, "sell-amount", "Sell amount");
  const minBuyAmount = ticketAmount(buyText, buy, "buy-amount", "Minimum buy");
  const maxSolverFee = ticketAmount(feeText, buy, "solver-fee", "Max solver fee", true);
  if (!/^\d+$/.test(nonce) || BigInt(nonce) > uint64Max)
    throw new TicketError("Enter a whole nonce from 0 to 18446744073709551615.", "nonce");
  if (!/^\d+$/.test(deadline) || BigInt(deadline) > uint64Max || BigInt(deadline) <= timeNow())
    throw new TicketError("Enter a future Unix timestamp in seconds.", "custom-deadline");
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
  solverReady?: boolean;
  client?: PublicClient;
  revision?: number;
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
  solverReady = true,
  client,
  revision,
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
  const [acceptedNonce, setAcceptedNonce] = useState<string>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"nonce" | "order">();
  const [balance, setBalance] = useState<{ asset: Address; amount: bigint }>();
  const assetOptions = assets.map(({ symbol }, value) => ({ value, label: symbol }));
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
    if (inPool || !solverReady) return;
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
  }, [key, solver, intents, inPool, solverReady]);

  useEffect(() => {
    if (!client || !settlement || !session) return;
    let active = true;
    void client
      .readContract({
        address: settlement,
        abi: settlementAbi,
        functionName: "escrowBalance",
        args: [session.address, sell.address],
      })
      .then(
        (amount) => {
          if (active) setBalance({ asset: sell.address, amount });
        },
        () => {
          if (active) setBalance(undefined);
        },
      );
    return () => {
      active = false;
    };
  }, [client, settlement, session, sell.address, revision]);

  async function suggest() {
    if (!session) return;
    setBusy("nonce");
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
      setBusy(undefined);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !solverReady) return;
    setBusy("order");
    setError("");
    setAcceptedNonce(undefined);
    try {
      if (inPool) throw new Error("Nonce already in the order book. Fill an unused nonce.");
      const order = draft();
      const value = hydrate(order);
      if (await nonceUsed(value.order.nonce))
        throw new Error("Nonce already used on-chain. Fill an unused nonce.");
      const signature = await session!.sign(value);
      await api(solver, "/intents", { intent: order, signature });
      setAcceptedNonce(nonce);
      refresh();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(undefined);
    }
  }

  const title = "Trade ticket";
  if (!settlement || !solver || !session)
    return (
      <Pane title={title} id="ticket">
        <p className="pane-empty">
          {!settlement
            ? "Configure the settlement contract to place orders."
            : !solver
              ? "Configure a solver URL to submit orders."
              : "Connect a wallet to place an order."}
        </p>
      </Pane>
    );

  let validation = "";
  let invalidField = "";
  try {
    draft();
  } catch (failure) {
    validation = errorText(failure);
    if (failure instanceof TicketError) invalidField = failure.field;
  }
  if (inPool) {
    validation = "Nonce already in the order book. Fill an unused nonce.";
    invalidField = "nonce";
  }
  const showValidation = Boolean(
    validation && acceptedNonce !== nonce && (sellText || buyText || invalidField === "buy-asset"),
  );
  function fieldError(field: string, hint?: string) {
    const invalid = showValidation && invalidField === field;
    return {
      "aria-invalid": invalid || undefined,
      "aria-describedby":
        [hint, invalid ? "ticket-validation" : undefined].filter(Boolean).join(" ") || undefined,
    };
  }

  const available = balance?.asset === sell.address ? balance.amount : undefined;
  const limit = rate(buyText, sellText);
  function reset() {
    setSell(0);
    setBuy(1);
    setSellText("");
    setBuyText("");
    setFee("0");
    setDuration("900");
    setCustom("");
    setNonce("0");
    setError("");
    setAcceptedNonce(undefined);
    setQuote(undefined);
  }

  const shownQuote = solverReady && !validation && quote?.key === key ? quote : undefined;
  const fill = shownQuote?.fill;

  return (
    <Pane
      title={title}
      id="ticket"
      end={
        <Button variant="text" disabled={Boolean(busy)} onClick={reset}>
          Reset ticket
        </Button>
      }
    >
      <form className="pane-body" onSubmit={submit}>
        <fieldset className="field-pair">
          <legend className="sr-only">Trading pair</legend>
          <Select
            id="sell-asset"
            label="Sell asset"
            value={sellIndex}
            onChange={setSell}
            options={assetOptions}
          />
          <button
            className="swap-btn"
            type="button"
            aria-label="Swap sell and buy assets"
            onClick={() => {
              setSell(buyIndex);
              setBuy(sellIndex);
              setSellText(buyText);
              setBuyText(sellText);
            }}
          >
            <ArrowDownUp size={15} aria-hidden="true" />
          </button>
          <Select
            id="buy-asset"
            label="Buy asset"
            {...fieldError("buy-asset")}
            value={buyIndex}
            onChange={setBuy}
            options={assetOptions}
          />
        </fieldset>
        <div className="field-grid-2">
          <div className="field">
            <label className="field-label" htmlFor="sell-amount">
              Sell amount ({sell.symbol})
            </label>
            <input
              id="sell-amount"
              className="input-control mono tabular"
              inputMode="decimal"
              {...fieldError("sell-amount", available === undefined ? undefined : "sell-escrow")}
              value={sellText}
              onChange={(e) => setSellText(e.target.value)}
            />
            {available !== undefined && (
              <small id="sell-escrow" className="field-hint">
                In escrow: {units(available, sell)} {sell.symbol}
              </small>
            )}
          </div>
          <div className="field">
            <label className="field-label" htmlFor="buy-amount">
              Minimum buy ({buy.symbol})
            </label>
            <input
              id="buy-amount"
              className="input-control mono tabular"
              {...fieldError("buy-amount")}
              inputMode="decimal"
              value={buyText}
              onChange={(e) => setBuyText(e.target.value)}
            />
          </div>
        </div>
        {limit && (
          <dl>
            <div className="kv-row">
              <dt>Limit price</dt>
              <dd>
                {limit} {buy.symbol}/{sell.symbol}
              </dd>
            </div>
          </dl>
        )}
        <Select
          id="deadline"
          label="Deadline"
          value={duration}
          onChange={setDuration}
          options={[
            { value: "300", label: "5 minutes" },
            { value: "900", label: "15 minutes" },
            { value: "3600", label: "1 hour" },
            { value: "86400", label: "24 hours" },
            { value: "custom", label: "Custom Unix timestamp" },
          ]}
        />
        {duration === "custom" && (
          <div className="field">
            <label className="field-label" htmlFor="custom-deadline">
              Unix timestamp
            </label>
            <input
              id="custom-deadline"
              className="input-control mono tabular"
              {...fieldError("custom-deadline")}
              inputMode="numeric"
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
            />
          </div>
        )}
        <div className="field-grid-2">
          <div className="field">
            <label className="field-label" htmlFor={nonceId}>
              Nonce
            </label>
            <div className="action-row">
              <input
                id={nonceId}
                className="input-control input-grow mono tabular"
                {...fieldError("nonce")}
                inputMode="numeric"
                value={nonce}
                onChange={(e) => setNonce(e.target.value)}
              />
              <Button
                variant="secondary"
                size="compact"
                shape="control"
                disabled={Boolean(busy)}
                onClick={() => void suggest()}
              >
                Fill unused nonce
              </Button>
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="solver-fee">
              Max solver fee ({buy.symbol})
            </label>
            <input
              id="solver-fee"
              className="input-control mono tabular"
              {...fieldError("solver-fee")}
              inputMode="decimal"
              value={fee}
              onChange={(e) => setFee(e.target.value)}
            />
          </div>
        </div>
        {shownQuote && (
          <div className="quote-box" aria-live="polite">
            <h3>Solver quote</h3>
            <p className="feedback">
              {shownQuote.error ??
                (fill ? "Estimated match" : "No compatible fill in the order book")}
            </p>
            {fill && (
              <dl>
                <div className="kv-row">
                  <dt>Matched sell</dt>
                  <dd>
                    {units(fill.sellAmount, sell)} {sell.symbol}
                  </dd>
                </div>
                <div className="kv-row">
                  <dt>Expected output</dt>
                  <dd>
                    {units(fill.buyAmount, buy)} {buy.symbol}
                  </dd>
                </div>
                <div className="kv-row">
                  <dt>Suggested fee</dt>
                  <dd>
                    {units(fill.solverFee, buy)} {buy.symbol}
                  </dd>
                </div>
              </dl>
            )}
          </div>
        )}
        {!solverReady && (
          <p className="feedback" role="status">
            Waiting for the solver before signing.
          </p>
        )}
        {showValidation && (
          <p id="ticket-validation" className="feedback error" role="alert">
            {validation}
          </p>
        )}
        {busy && (
          <p role="status" className="feedback">
            {busy === "nonce"
              ? "Checking for an unused nonce…"
              : "Waiting for signature and submission…"}
          </p>
        )}
        <Button
          type="submit"
          variant="primary"
          shape="control"
          disabled={Boolean(busy || validation || !solverReady || acceptedNonce === nonce)}
          aria-describedby={showValidation ? "ticket-validation" : undefined}
        >
          Sign and submit order
          <ArrowRight size={15} aria-hidden="true" />
        </Button>
        {error && (
          <p role="alert" className="feedback error">
            {error}
          </p>
        )}
        {acceptedNonce !== undefined && (
          <p role="status" className="feedback success">
            Order #{acceptedNonce} accepted
          </p>
        )}
      </form>
    </Pane>
  );
}
