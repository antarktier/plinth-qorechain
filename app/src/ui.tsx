/// <reference lib="es2023.intl" />

import type { ReactNode } from "react";
import { BaseError, formatUnits } from "viem";
import type { Asset } from "./protocol";

export const short = (value: string) =>
  value.length > 15 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;

export function errorText(error: unknown) {
  if (error instanceof BaseError) return error.shortMessage;
  if (error instanceof TypeError && /fetch|network/i.test(error.message))
    return "Connection failed. Check the network and try again.";
  return error instanceof Error ? error.message : "The request failed. Try again.";
}

export const timeNow = () => Math.floor(Date.now() / 1000);

export const exactUnits = (value: string | bigint, asset?: Asset) =>
  formatUnits(BigInt(value), asset?.decimals ?? 0);

function displayAmount(exact: string, maximumFractionDigits: number) {
  const formatted = new Intl.NumberFormat("en-US", { maximumFractionDigits }).format(
    exact as `${number}`,
  );
  return (
    <span className="amount" title={exact}>
      {formatted === exact ? (
        formatted
      ) : (
        <>
          <span aria-hidden="true">{formatted}</span>
          <span className="sr-only">{exact}</span>
        </>
      )}
    </span>
  );
}

export function units(value: string | bigint, asset?: Asset) {
  return displayAmount(exactUnits(value, asset), Math.min(asset?.decimals ?? 0, 6));
}

export function rate(output: string, input: string) {
  const ratio = Number(output) / Number(input);
  return Number.isFinite(ratio) && ratio > 0 ? displayAmount(String(ratio), 6) : null;
}

export function Pane({
  title,
  end,
  children,
  id,
}: {
  title: string;
  end?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section
      className="surface-card pane"
      id={id}
      tabIndex={id ? -1 : undefined}
      aria-label={title}
    >
      <div className="pane-head">
        <h2>{title}</h2>
        {end}
      </div>
      {children}
    </section>
  );
}

export function Tx({ hash, local }: { hash: string; local: boolean }) {
  return local ? (
    <code className="mono" title={hash}>
      {short(hash)}
    </code>
  ) : (
    <a
      className="tx-link"
      href={`https://explore.qore.network/tx/${hash}`}
      target="_blank"
      rel="noreferrer"
      title={hash}
    >
      {short(hash)}
    </a>
  );
}

export function Account({ address, local }: { address: string; local: boolean }) {
  return local ? (
    <code className="mono" title={address}>
      {short(address)}
    </code>
  ) : (
    <a
      className="tx-link"
      href={`https://explore.qore.network/address/${address}`}
      target="_blank"
      rel="noreferrer"
      title={address}
    >
      {short(address)}
    </a>
  );
}
