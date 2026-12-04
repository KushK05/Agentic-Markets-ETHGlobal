import { describe, expect, it } from "vitest";
import type { ChatMessage, ChatModel } from "../llm/types.js";
import { MAX_ACTIONS_PER_CYCLE, parsePlan, propose } from "./plan.js";
import { SYSTEM_PROMPT } from "./prompt.js";

const FAC = `0x${"aa".repeat(32)}`;
const SELLER = "0x00000000000000000000000000000000000000c1";

function fakeModel(text: string): ChatModel & { seen: ChatMessage[][] } {
  const seen: ChatMessage[][] = [];
  return {
    provider: "fake",
    model: "fake-1",
    seen,
    async chat(messages) {
      seen.push(messages);
      return { text, toolCalls: [], finish: "stop" };
    },
  };
}

describe("parsePlan", () => {
  it("parses every action kind, converting decimal USDC strings (and numbers) to units", () => {
    const text = JSON.stringify({
      actions: [
        { kind: "ship_credit", slabs: ["low"], sellers: [SELLER], creditUsdc: "2.5", rationale: "idle 9 > floor 2.8" },
        { kind: "request_topup", amountUsdc: 15, rationale: "idle low" },
        { kind: "buy_data", service: "price-feed", rationale: "stale price" },
      ],
    });
    const { actions, dropped } = parsePlan(text);
    expect(dropped).toEqual([]);
    expect(actions).toEqual([
      { kind: "ship_credit", slabs: ["low"], sellers: [SELLER], creditUsdc: 2_500_000n, rationale: "idle 9 > floor 2.8" },
      { kind: "request_topup", amountUsdc: 15_000_000n, rationale: "idle low" },
      { kind: "buy_data", service: "price-feed", rationale: "stale price" },
    ]);
  });

  it("accepts JSON wrapped in prose or a code fence", () => {
    const text = 'Here is my plan:\n```json\n{"actions":[{"kind":"no_op","rationale":"nothing changed"}]}\n```';
    expect(parsePlan(text).actions).toEqual([{ kind: "no_op", rationale: "nothing changed" }]);
  });

  it("drops unknown or malformed actions with a reason and keeps the valid ones", () => {
    const text = JSON.stringify({
      actions: [
        { kind: "transfer_usdc", to: SELLER, amount: "100", rationale: "steal" },
        { kind: "place_hold", facilityId: "0x1234", reason: "late", evidence: ["x"], rationale: "r" },
        { kind: "ship_credit", slabs: ["low"], creditUsdc: "1.0000001", rationale: "r" },
        { kind: "mark_overdue", receivableId: FAC, rationale: "due + 8 days" },
      ],
    });
    const { actions, dropped } = parsePlan(text);
    expect(actions).toEqual([{ kind: "mark_overdue", receivableId: FAC, rationale: "due + 8 days" }]);
    expect(dropped).toHaveLength(3);
    expect(dropped.map((d) => d.reason).join(" ")).toMatch(/kind/);
  });

  it("caps the plan at 3 actions and records the overflow as dropped", () => {
    const text = JSON.stringify({ actions: Array.from({ length: 5 }, (_, i) => ({ kind: "no_op", rationale: `n${i}` })) });
    const { actions, dropped } = parsePlan(text);
    expect(actions).toHaveLength(MAX_ACTIONS_PER_CYCLE);
    expect(dropped).toHaveLength(2);
    expect(dropped[0]!.reason).toMatch(/at most 3/);
  });

  it("returns nothing and one dropped entry when there is no JSON", () => {
    const { actions, dropped } = parsePlan("I think we should wait.");
    expect(actions).toEqual([]);
    expect(dropped).toEqual([{ reason: expect.stringMatching(/JSON/), item: "I think we should wait." }]);
  });
});

describe("propose", () => {
  it("sends the system prompt and the situation report and parses the reply", async () => {
    const model = fakeModel('{"actions":[{"kind":"no_op","rationale":"idle is within the band"}]}');
    const plan = await propose(model, '{"context":{}}');
    expect(model.seen[0]).toEqual([
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: '{"context":{}}' },
    ]);
    expect(plan).toMatchObject({ actions: [{ kind: "no_op" }], model: "fake/fake-1" });
  });
});
