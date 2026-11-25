import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

await test("Diana ignores literal separators and still rejects unknown options", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "plinth-diana-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("./diana.ts", import.meta.url));
  for (const [args, expected] of [
    [["check-balances"], /Run bun diana:accounts first/],
    [["--", "check-balances", "--"], /Run bun diana:accounts first/],
    [["--", "check-balances", "--", "--unknown"], /Unknown command option/],
  ] as const) {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd,
      encoding: "utf8",
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, expected);
  }
});
