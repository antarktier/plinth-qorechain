import { writeFileSync } from "node:fs";
import { bytesToHex } from "viem";
import { encodeIntent, intentMessageBytes } from "../src/index.js";
import { sampleIntent } from "./sample-intent.js";

const fixture = {
  intent: sampleIntent,
  encoded: bytesToHex(encodeIntent(sampleIntent)),
  message: bytesToHex(intentMessageBytes(sampleIntent)),
};
const json = JSON.stringify(
  fixture,
  (_, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
  2,
);
writeFileSync(
  new URL("../../../contracts/test/fixtures/intent.json", import.meta.url),
  json + "\n",
);
