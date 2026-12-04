import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ensureOfficerIdentity, OFFICER_NAME } from "./identity.js";

const EVM = "0x00000000000000000000000000000000000000A9" as const;

describe("ensureOfficerIdentity", () => {
  it("publishes an HCS-14 profile once and reuses the stored entry afterwards", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "officer-")), "officer.json");
    const published: unknown[] = [];
    const publish = async (p: unknown) => (published.push(p), { sequenceNumber: 321, txId: "0.0.2@1.1" });
    const first = await ensureOfficerIdentity({ file, account: "LENDER_A", accountId: "0.0.5001", evmAddress: EVM, publish, now: () => new Date(0) });
    expect(first.published).toBe(true);
    expect(first.identity).toMatchObject({ name: OFFICER_NAME, accountId: "0.0.5001", hcsSequence: 321, uaid: expect.stringMatching(/^uaid:aid:.*uid=0\.0\.5001/) });
    expect(published).toEqual([expect.objectContaining({ name: OFFICER_NAME, role: "lender", accountId: "0.0.5001" })]);
    expect(JSON.parse(readFileSync(file, "utf8")).LENDER_A.uaid).toBe(first.identity.uaid);

    const again = await ensureOfficerIdentity({ file, account: "LENDER_A", accountId: "0.0.5001", evmAddress: EVM, publish });
    expect(again).toEqual({ identity: first.identity, published: false });
    expect(published).toHaveLength(1);
  });
});
