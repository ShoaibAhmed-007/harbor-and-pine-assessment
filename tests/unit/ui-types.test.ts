import { describe, expect, it } from "vitest";
import { isUiAnswer, type UiAnswer } from "@/lib/shared/types";
import type { VerifiedAnswer } from "@/lib/rag/schema";
import * as ragStrings from "@/lib/rag/strings";
import * as sharedStrings from "@/lib/shared/strings";
import { chipLabel } from "@/lib/shared/chip";
import { chipLabel as renderChip } from "@/lib/rag/render";
import { verifyModelOutput } from "@/lib/rag/verify";
import { ask, claim, ctx, emptyOutput, nameMasks } from "./rag-fixtures";

// Compile-time guard: the server's VerifiedAnswer must be assignable to the client-safe UiAnswer. If either side changes shape,
// `tsc` (npm run typecheck) fails here.
const assignable = (a: VerifiedAnswer): UiAnswer => a;
void assignable;

describe("UI and server stay in sync", () => {
  it("the UI and the server use ONE definition of the fixed strings and the chip label", () => {
    expect(ragStrings.ABSTENTION_OPENING).toBe(sharedStrings.ABSTENTION_OPENING);
    expect(ragStrings.NOT_COVERED_SENTENCES).toBe(sharedStrings.NOT_COVERED_SENTENCES);
    expect(ragStrings.ROLE_NOTICE).toBe("I can't verify anyone's role. This is what the SOP requires:");
    expect(renderChip).toBe(chipLabel);
  });
  it("a real verified answer passes the UI guard; malformed shapes do not", () => {
    const v = verifyModelOutput({ output: { ...emptyOutput(), asks: [ask("a1", "door code")], claims: [claim({ id: "c1", handle: "S1", text: "Door codes are never sent earlier than 12:00 PM.",
      quote_fragments: ["Never send door codes earlier than 12:00 PM on the arrival day"] })] }, question: "When can I send a door code?", context: ctx("SOP01#3"), nameMasks });
    expect(isUiAnswer(v.answer)).toBe(true);
    for (const bad of [null, {}, [], { ...v.answer, claims: "x" }, { ...v.answer, status: "error" }, { ...v.answer, asker_role_claim: "yes" }]) expect(isUiAnswer(bad)).toBe(false);
  });
});
