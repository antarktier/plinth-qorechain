import type { ReactNode } from "react";
import { formatUnits } from "viem";
import type { Asset } from "./protocol";

export const short = (value: string) =>
  value.length > 15 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
export const timeNow = () => Math.floor(Date.now() / 1000);
export const units = (value: string | bigint, asset?: Asset) =>
  asset ? formatUnits(BigInt(value), asset.decimals) : String(value);
export function rate(output: string, input: string) {
  const ratio = Number(output) / Number(input);
  return Number.isFinite(ratio) && ratio > 0 ? Number(ratio.toPrecision(7)).toString() : "—";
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
    <section className="pane" id={id} aria-label={title}>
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
    <code title={hash}>{short(hash)}</code>
  ) : (
    <a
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
    <code title={address}>{short(address)}</code>
  ) : (
    <a
      href={`https://explore.qore.network/address/${address}`}
      target="_blank"
      rel="noreferrer"
      title={address}
    >
      {short(address)}
    </a>
  );
}
