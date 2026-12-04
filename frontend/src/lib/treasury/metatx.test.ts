import { describe, expect, it } from "vitest";
import fixture from "./fixtures/approve-meta.json";
import { digestOf, verifyOwnerMeta, type Expectation } from "./metatx";
import type { WireMetaTx } from "./api";

// Generated with @bloxchain/sdk 2.0.2 buildMetaTxTypedData + viem hashTypedData (a reviewed top-up's meta-approval).
const unsigned = fixture.unsigned as unknown as WireMetaTx;
const expectation: Expectation = { kind: "approve", txId: "7", account: fixture.account, topUp: fixture.topUp, chainId: 84532 };
const clone = (): WireMetaTx => JSON.parse(JSON.stringify(unsigned));

describe("digestOf", () => {
  it("matches the SDK's EIP-712 digest", () => {
    expect(digestOf(unsigned, fixture.account, 84532, "1.1.0")).toBe(unsigned.message);
  });
});

describe("verifyOwnerMeta", () => {
  it("accepts the approval it was asked for", () => {
    expect(() => verifyOwnerMeta(unsigned, fixture.typedData, expectation)).not.toThrow();
  });

  it("refuses a digest that does not hash the meta-transaction", () => {
    const m = clone();
    m.message = `0x${"00".repeat(32)}`;
    expect(() => verifyOwnerMeta(m, fixture.typedData, expectation)).toThrow(/digest/);
    const n = clone();
    (n.txRecord.params as Record<string, unknown>).executionParams = "0x";
    expect(() => verifyOwnerMeta(n, fixture.typedData, expectation)).toThrow(/digest/);
  });

  it("refuses anything but the expected action on the expected request", () => {
    expect(() => verifyOwnerMeta(unsigned, fixture.typedData, { ...expectation, kind: "cancel" })).toThrow(/cancel/);
    expect(() => verifyOwnerMeta(unsigned, fixture.typedData, { ...expectation, txId: "8" })).toThrow(/request #7/);
    expect(() => verifyOwnerMeta(unsigned, fixture.typedData, { ...expectation, account: "0x00000000000000000000000000000000000000bb" })).toThrow(/treasury/);
    expect(() => verifyOwnerMeta(unsigned, fixture.typedData, { ...expectation, topUp: "0x00000000000000000000000000000000000000cc" })).toThrow(/top-up/);
    expect(() => verifyOwnerMeta(unsigned, fixture.typedData, { ...expectation, chainId: 1 })).toThrow(/chain/);
    const m = clone();
    (m.params as Record<string, unknown>).action = 5;
    expect(() => verifyOwnerMeta(m, fixture.typedData, expectation)).toThrow();
  });

  it("refuses an unknown domain version", () => {
    expect(() => verifyOwnerMeta(unsigned, { domain: { version: "x" } }, expectation)).toThrow(/version/);
  });
});
