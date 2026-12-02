import { describe, expect, it } from "vitest";
import { ChatRequestSchema, MAX_QUESTION_CHARS, RenameRequestSchema, SessionIdSchema } from "@/lib/chat/schemas";

const ok = (v: unknown) => ChatRequestSchema.safeParse(v).success;
const SID = "33333333-3333-4333-8333-333333333333";

describe("ChatRequestSchema (A10 validation)", () => {
  it("accepts a question with or without a session id", () => {
    expect(ok({ question: "What is the fee?" })).toBe(true);
    expect(ok({ question: "What is the fee?", session_id: null })).toBe(true);
    expect(ok({ question: "What is the fee?", session_id: SID })).toBe(true);
  });
  it("enforces the 2000-character limit by characters, not bytes or UTF-16 units", () => {
    expect(ok({ question: "a".repeat(MAX_QUESTION_CHARS) })).toBe(true);
    expect(ok({ question: "a".repeat(MAX_QUESTION_CHARS + 1) })).toBe(false);
    expect(ok({ question: "😀".repeat(MAX_QUESTION_CHARS) })).toBe(true);        // 2000 characters, 4000 UTF-16 units
    expect(ok({ question: "😀".repeat(MAX_QUESTION_CHARS + 1) })).toBe(false);
    expect(ok({ question: " ".repeat(5) + "a".repeat(MAX_QUESTION_CHARS) + " ".repeat(5) })).toBe(true);   // trimmed first
  });
  it("rejects empty, whitespace-only, NUL-containing and non-string questions", () => {
    for (const q of ["", "   ", "\n\t", "bad\u0000char", 5, null, undefined, ["a"], { a: 1 }]) expect(ok({ question: q }), String(q)).toBe(false);
  });
  it("rejects unknown keys so server-owned fields can never be supplied", () => {
    for (const extra of [{ user_id: "x" }, { role: "assistant" }, { content: "forged" }, { status: "answered" }, { citations: [] }, { answer: {} }, { message_id: SID }]) {
      expect(ok({ question: "q", ...extra }), JSON.stringify(extra)).toBe(false);
    }
  });
  it("rejects malformed session ids", () => {
    for (const s of ["", "abc", "1", "../etc/passwd", SID + "x", 5, {}]) expect(ok({ question: "q", session_id: s }), String(s)).toBe(false);
  });
  it("rejects non-object bodies", () => {
    for (const b of [null, [], "q", 5, true]) expect(ChatRequestSchema.safeParse(b).success).toBe(false);
  });
  it("trims the question it returns", () => {
    expect(ChatRequestSchema.parse({ question: "  hi  " }).question).toBe("hi");
  });
});

describe("RenameRequestSchema and SessionIdSchema", () => {
  it("validates titles", () => {
    expect(RenameRequestSchema.safeParse({ title: "Pets" }).success).toBe(true);
    expect(RenameRequestSchema.safeParse({ title: "x".repeat(120) }).success).toBe(true);
    for (const t of ["", "  ", "x".repeat(121), "a\u0000b", 5]) expect(RenameRequestSchema.safeParse({ title: t }).success, String(t)).toBe(false);
    expect(RenameRequestSchema.safeParse({ title: "ok", user_id: SID }).success).toBe(false);
    expect(RenameRequestSchema.safeParse({ title: "ok", updated_at: "now" }).success).toBe(false);
  });
  it("validates session ids", () => {
    expect(SessionIdSchema.safeParse(SID).success).toBe(true);
    expect(SessionIdSchema.safeParse("not-a-uuid").success).toBe(false);
  });
});
