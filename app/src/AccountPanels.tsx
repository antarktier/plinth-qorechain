import { useEffect, useState, type FormEvent } from "react";
import { batchIntentMessageBytes } from "@plinth/intent";
import { addressFromBytes, pqVerify } from "@qorechain/qoresign";
import { fetchEvmWindow, type EvmWindow } from "@qorechain/qoresign/network";
import {
  bytesToHex,
  hexToBytes,
  keccak256,
  size,
  zeroAddress,
  type Hex,
  type PublicClient,
} from "viem";
import { Button, Disclosure, SegmentedTabs, Select } from "./components";
import { mockSignature } from "./dev-keys";
import {
  hydrate,
  keyStatusAddress,
  pqAbi,
  settlementAbi,
  tokenAbi,
  verifyAddress,
  type Network,
  type PoolIntent,
} from "./protocol";
import { amount } from "./Ticket";
import { Account, errorText, Pane, Tx, units } from "./ui";
import type { Session } from "./wallet";

type PanelProps = {
  network: Network;
  client: PublicClient;
  session?: Session;
  local: boolean;
  revision: number;
};

export function Escrow({
  network,
  client,
  session,
  local,
  revision,
  nonceUsed,
  refresh,
}: PanelProps & {
  nonceUsed(this: void, nonce: bigint): Promise<boolean>;
  refresh(this: void): void;
}) {
  const [rows, setRows] = useState<{ wallet: bigint; escrow?: bigint }[]>();
  const [readError, setReadError] = useState("");
  const [assetIndex, setAssetIndex] = useState(0);
  const [operation, setOperation] = useState<"deposit" | "withdraw">("deposit");
  const [value, setValue] = useState("");
  const [nonce, setNonce] = useState("0");
  const [nonceStatus, setNonceStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [tx, setTx] = useState<Hex>();
  const [error, setError] = useState("");
  const { assets, settlement } = network;

  useEffect(() => {
    if (!session) return;
    let active = true;
    const account = session.address;
    void Promise.all(
      assets.map(async ({ address }) => {
        const [wallet, escrow] = await Promise.all([
          address === zeroAddress
            ? client.getBalance({ address: account })
            : client.readContract({
                address,
                abi: tokenAbi,
                functionName: "balanceOf",
                args: [account],
              }),
          settlement
            ? client.readContract({
                address: settlement,
                abi: settlementAbi,
                functionName: "escrowBalance",
                args: [account, address],
              })
            : undefined,
        ]);
        return { wallet, escrow };
      }),
    ).then(
      (values) => {
        if (active) {
          setRows(values);
          setReadError("");
        }
      },
      (failure) => {
        if (active) setReadError(errorText(failure));
      },
    );
    return () => {
      active = false;
    };
  }, [session, assets, settlement, client, revision]);

  const asset = assets[assetIndex];
  const available =
    operation === "withdraw" ? rows?.[assetIndex]?.escrow : rows?.[assetIndex]?.wallet;
  let amountError = "";
  if (value) {
    try {
      const quantity = amount(value, asset.decimals);
      if (quantity === 0n) throw new Error("Enter an amount greater than zero.");
      if (available !== undefined && quantity > available)
        throw new Error(
          operation === "withdraw"
            ? "Enter an amount within your escrow balance."
            : "Enter an amount within your wallet balance.",
        );
    } catch (failure) {
      amountError = errorText(failure);
    }
  }

  async function transact(event: FormEvent) {
    event.preventDefault();
    if (!session || !settlement || busy || !value || amountError) return;
    setBusy(true);
    setTx(undefined);
    setError("");
    try {
      const quantity = amount(value, asset.decimals);
      if (!quantity) throw new Error("Enter a positive amount.");
      const wallet = await session.wallet();
      const confirm = async (pending: Promise<Hex>) => {
        const hash = await pending;
        const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval: 700 });
        if (receipt.status !== "success" || receipt.transactionHash !== hash)
          throw new Error("Transaction reverted or was replaced.");
        return hash;
      };
      const defaults = { account: wallet.account ?? session.address, chain: wallet.chain };
      if (operation === "withdraw") {
        setTx(
          await confirm(
            wallet.writeContract({
              ...defaults,
              address: settlement,
              abi: settlementAbi,
              functionName: "withdraw",
              args: [asset.address, quantity],
            }),
          ),
        );
      } else if (asset.address === zeroAddress) {
        setTx(
          await confirm(
            wallet.writeContract({
              ...defaults,
              address: settlement,
              abi: settlementAbi,
              functionName: "depositNative",
              value: quantity,
            }),
          ),
        );
      } else {
        await confirm(
          wallet.writeContract({
            ...defaults,
            address: asset.address,
            abi: tokenAbi,
            functionName: "approve",
            args: [settlement, quantity],
          }),
        );
        setTx(
          await confirm(
            wallet.writeContract({
              ...defaults,
              address: settlement,
              abi: settlementAbi,
              functionName: "depositToken",
              args: [asset.address, quantity],
            }),
          ),
        );
      }
      setValue("");
      refresh();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function checkNonce() {
    try {
      if (!/^\d+$/.test(nonce) || BigInt(nonce) >= 1n << 64n)
        throw new Error("Enter a valid uint64 nonce.");
      setNonceStatus(
        (await nonceUsed(BigInt(nonce))) ? `Nonce #${nonce} used` : `Nonce #${nonce} unused`,
      );
    } catch (failure) {
      setNonceStatus(errorText(failure));
    }
  }

  return (
    <Pane title="Escrow balances" id="escrow">
      {!session && <p className="pane-empty">Connect a wallet to view balances and move assets.</p>}
      {session && !settlement && (
        <p className="pane-empty">Configure the settlement contract to use escrow.</p>
      )}
      {session && !rows && !readError && (
        <p className="pane-empty" role="status">
          Reading balances…
        </p>
      )}
      {readError && (
        <p role="alert" className="pane-empty feedback error">
          {readError}
        </p>
      )}
      {rows && (
        <div className="table-scroll" role="region" aria-label="Scrollable balances" tabIndex={0}>
          <table className="data-table" aria-label="Wallet and escrow balances">
            <thead>
              <tr>
                <th scope="col">Asset</th>
                <th scope="col" className="num">
                  Wallet
                </th>
                {settlement && (
                  <th scope="col" className="num">
                    Escrow
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {assets.map((asset, index) => (
                <tr key={asset.address}>
                  <th scope="row">{asset.symbol}</th>
                  <td className="num">{units(rows[index].wallet, asset)}</td>
                  {rows[index].escrow !== undefined && (
                    <td className="num" data-testid={`escrow-${asset.symbol}`}>
                      {units(rows[index].escrow, asset)}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {session && settlement && (
        <div className="pane-body" style={{ borderTop: "1px solid var(--line)" }}>
          <SegmentedTabs<"deposit" | "withdraw">
            label="Escrow operation"
            value={operation}
            disabled={busy}
            onChange={(next) => {
              setOperation(next);
              setValue("");
              setError("");
              setTx(undefined);
            }}
            options={[
              { value: "deposit", label: "Deposit" },
              { value: "withdraw", label: "Withdraw" },
            ]}
          />
          <form className="section-stack" onSubmit={transact}>
            <div className="field-grid-2">
              <Select
                id="escrow-asset"
                label="Asset"
                value={assetIndex}
                onChange={setAssetIndex}
                options={assets.map(({ symbol }, value) => ({ value, label: symbol }))}
              />
              <div className="field">
                <label className="field-label" htmlFor="escrow-amount">
                  Amount ({asset.symbol})
                </label>
                <input
                  id="escrow-amount"
                  className="input-control mono tabular"
                  inputMode="decimal"
                  value={value}
                  aria-invalid={Boolean(amountError)}
                  aria-describedby={amountError ? "escrow-amount-error" : undefined}
                  onChange={(e) => setValue(e.target.value)}
                />
              </div>
            </div>
            {available !== undefined && (
              <p className="field-hint">
                Available {operation === "withdraw" ? "in escrow" : "in wallet"}:{" "}
                {units(available, asset)} {asset.symbol}
              </p>
            )}
            {amountError && (
              <p id="escrow-amount-error" className="feedback error" role="alert">
                {amountError}
              </p>
            )}
            {busy && (
              <p className="feedback" role="status">
                Waiting for transaction confirmation…
              </p>
            )}
            <Button
              type="submit"
              variant="secondary"
              shape="control"
              disabled={!value || Boolean(amountError) || busy}
            >
              {operation === "deposit" ? "Deposit to escrow" : "Withdraw from escrow"}
            </Button>
            {error && (
              <p role="alert" className="feedback error">
                {error}
              </p>
            )}
            {tx && (
              <p role="status" className="feedback success">
                Confirmed <Tx hash={tx} local={local} />
              </p>
            )}
          </form>
          <div className="field" style={{ borderTop: "1px solid var(--line)", paddingTop: 12 }}>
            <label className="field-label" htmlFor="chain-nonce">
              On-chain nonce
            </label>
            <div className="action-row">
              <input
                id="chain-nonce"
                className="input-control input-grow mono tabular"
                inputMode="numeric"
                value={nonce}
                onChange={(e) => {
                  setNonce(e.target.value);
                  setNonceStatus("");
                }}
              />
              <Button
                variant="secondary"
                size="compact"
                shape="control"
                disabled={!settlement || !session}
                onClick={() => void checkNonce()}
              >
                Check nonce
              </Button>
            </div>
            {nonceStatus && (
              <p className="feedback" role="status">
                {nonceStatus}
              </p>
            )}
          </div>
        </div>
      )}
    </Pane>
  );
}

export function Verification({
  network,
  client,
  session,
  local,
  revision,
  intents,
  selected,
  onSelect,
}: PanelProps & {
  intents: PoolIntent[];
  selected: string;
  onSelect(this: void, id: string): void;
}) {
  const [keyRead, setKey] = useState<{
    account: Session["address"];
    data: readonly [boolean, number, Hex, boolean];
  }>();
  const [windowRead, setWindow] = useState<{ account: Session["address"]; data: EvmWindow }>();
  const [keyError, setKeyError] = useState("");
  const [windowError, setWindowError] = useState("");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const current = intents.find(({ id }) => id === selected);
  const account = current?.intent.order.trader ?? session?.address;
  const key = keyRead?.account === account ? keyRead?.data : undefined;
  const window = windowRead?.account === account ? windowRead?.data : undefined;
  const message = current
    ? bytesToHex(batchIntentMessageBytes(hydrate(current.intent)))
    : undefined;
  const keyStatus = (trader: Session["address"]) =>
    client.readContract({
      address: keyStatusAddress,
      abi: pqAbi,
      functionName: "pqcKeyStatus",
      args: [trader],
    });

  useEffect(() => {
    if (!account) return;
    let active = true;
    setKeyError("");
    setWindowError("");
    void keyStatus(account).then(
      (data) => {
        if (active) setKey({ account, data });
      },
      (error) => {
        if (active) setKeyError(errorText(error));
      },
    );
    if (!local && network.rest)
      void fetchEvmWindow({
        rest: network.rest,
        address: addressFromBytes(hexToBytes(account)).bech32,
      }).then(
        (data) => {
          if (active) setWindow({ account, data });
        },
        (error) => {
          if (active) setWindowError(errorText(error));
        },
      );
    return () => {
      active = false;
    };
  }, [client, account, local, network.rest, revision]);

  useEffect(() => {
    setResult("");
  }, [selected]);

  async function verify() {
    if (!current || !message) return;
    setBusy(true);
    setResult("");
    try {
      const [registered, algorithm, pubkey, proven] = await keyStatus(current.intent.order.trader);
      if (!registered || !proven || algorithm !== 1)
        throw new Error("Trader has no proven ML-DSA-87 key.");
      if (
        local &&
        !pqVerify(hexToBytes(pubkey), hexToBytes(message), hexToBytes(current.signature))
      ) {
        setResult("Invalid ML-DSA-87 signature");
        return;
      }
      const signature = local ? mockSignature(pubkey, message) : current.signature;
      const valid = await client.readContract({
        address: verifyAddress,
        abi: pqAbi,
        functionName: "pqcVerify",
        args: [pubkey, signature, message],
      });
      setResult(
        valid
          ? local
            ? "ML-DSA-87 valid · Anvil mock accepted"
            : "On-chain PQC signature valid"
          : "PQC verification failed",
      );
    } catch (failure) {
      setResult(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Pane title="PQC verification" id="verification">
      <div className="pane-body">
        {account ? (
          <Account address={account} local={local} />
        ) : (
          !intents.length && (
            <p className="feedback">
              Connect a wallet to check its PQC key, or inspect an order when one is available.
            </p>
          )
        )}
        {account && !key && !keyError && (
          <p className="feedback" role="status">
            Reading key status…
          </p>
        )}
        {(key || window) && (
          <dl>
            {key && (
              <>
                <div className="kv-row">
                  <dt>Registered</dt>
                  <dd>{key[0] ? "Yes" : "No"}</dd>
                </div>
                {key[0] && (
                  <>
                    <div className="kv-row">
                      <dt>Algorithm</dt>
                      <dd>{key[1] === 1 ? "ML-DSA-87" : key[1]}</dd>
                    </div>
                    <div className="kv-row">
                      <dt>Possession proven</dt>
                      <dd>{key[3] ? "Yes" : "No"}</dd>
                    </div>
                  </>
                )}
                {size(key[2]) > 0 && (
                  <>
                    <div className="kv-row">
                      <dt>Public key length</dt>
                      <dd>{new Intl.NumberFormat("en").format(size(key[2]))} B</dd>
                    </div>
                    <div className="kv-row">
                      <dt>Fingerprint</dt>
                      <dd>
                        <code className="mono" title={keccak256(key[2])}>
                          {keccak256(key[2]).slice(0, 14)}…
                        </code>
                      </dd>
                    </div>
                  </>
                )}
              </>
            )}
            {window && (
              <div className="kv-row">
                <dt>EVM window</dt>
                <dd>{window.live ? "Open" : window.found ? "Closed" : "None"}</dd>
              </div>
            )}
            {window?.live && (
              <>
                <div className="kv-row">
                  <dt>Remaining blocks</dt>
                  <dd>{String(window.remainingBlocks)}</dd>
                </div>
                <div className="kv-row">
                  <dt>Remaining transactions</dt>
                  <dd>{String(window.remainingTxs)}</dd>
                </div>
              </>
            )}
          </dl>
        )}
        {keyError && (
          <p role="alert" className="feedback error">
            {keyError}
          </p>
        )}
        {windowError && (
          <p role="alert" className="feedback error">
            {windowError}
          </p>
        )}
        {intents.length > 0 && (
          <Select
            id="verify-order"
            label="Order to verify"
            value={current?.id ?? null}
            onChange={onSelect}
            placeholder="Select an order"
            disabled={busy}
            options={[
              { value: "", label: "Select an order" },
              ...intents.map(({ id, intent: { order } }) => ({
                value: id,
                label: (
                  <code>
                    {order.trader.slice(0, 10)}… #{order.nonce}
                  </code>
                ),
              })),
            ]}
          />
        )}
        {current && (
          <Button variant="secondary" shape="control" disabled={busy} onClick={() => void verify()}>
            Verify signature
          </Button>
        )}
        {busy && (
          <p className="feedback" role="status">
            Checking signature…
          </p>
        )}
        {result && (
          <p role="status" className="feedback">
            {result}
          </p>
        )}
        {message && (
          <Disclosure summary="Signed payload">
            <pre className="payload-pre">{message}</pre>
          </Disclosure>
        )}
      </div>
    </Pane>
  );
}
