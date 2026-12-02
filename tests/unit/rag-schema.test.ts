import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  MODEL_REASONS, ModelOutputShape, STORED_REASONS, VerifiedAnswerSchema, modelOutputJsonSchema, parseModelOutput, type VerifiedAnswer,
} from "@/lib/rag/schema";
import { emptyOutput } from "./rag-fixtures";

type J = Record<string, unknown>;
// OpenAI strict mode: every object lists all its keys as required and forbids extra keys.
function strictProblems(node: unknown, path = "$"): string[] {
  const out: string[] = [];
  if (Array.isArray(node)) { node.forEach((n, i) => out.push(...strictProblems(n, `${path}[${i}]`))); return out; }
  if (!node || typeof node !== "object") return out;
  const o = node as J;
  if (o.type === "object") {
    const props = Object.keys((o.properties as J) ?? {});
    if (o.additionalProperties !== false) out.push(`${path}: additionalProperties is not false`);
    if (JSON.stringify([...((o.required as string[]) ?? [])].sort()) !== JSON.stringify([...props].sort())) out.push(`${path}: required != properties`);
  }
  for (const k of ["minItems", "maxItems", "minLength", "maxLength", "minimum", "maximum", "pattern", "default"]) {
    if (k in o) out.push(`${path}: unexpected ${k} (limits are enforced after parsing)`);
  }
  for (const [k, v] of Object.entries(o)) out.push(...strictProblems(v, `${path}.${k}`));
  return out;
}
const find = (node: unknown, pred: (o: J) => boolean): J[] => {
  const hits: J[] = [];
  const walk = (n: unknown) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (n && typeof n === "object") { if (pred(n as J)) hits.push(n as J); Object.values(n).forEach(walk); }
  };
  walk(node);
  return hits;
};

describe("ModelOutput JSON schema sent to OpenAI", () => {
  const schema = modelOutputJsonSchema();
  it("is strict: all keys required, additionalProperties false everywhere, no count or length limits", () => {
    expect(strictProblems(schema)).toEqual([]);
    expect("$schema" in schema).toBe(false);
  });
  it("lists exactly four not_covered reasons and never 'unverified'", () => {
    const reasons = find(schema, (o) => Array.isArray(o.enum) && (o.enum as string[]).includes("absent"));
    expect(reasons).toHaveLength(1);
    expect(reasons[0].enum).toEqual(["absent", "sop_says_not_covered", "excluded_resource", "needs_unstated_step"]);
    expect(JSON.stringify(schema)).not.toContain("unverified");
    expect(MODEL_REASONS).toHaveLength(4);
  });
  it("uses nullable (not optional) for actor, template_id, handle and quote_fragments", () => {
    const top = Object.keys((schema.properties as J));
    expect(top.sort()).toEqual(["asker_role_claim", "asks", "claims", "not_covered", "relationships"]);
    expect(JSON.stringify(schema)).toContain('"type":"null"');
  });
  it("stays in sync with the zod shape used to parse replies", () => {
    expect(JSON.stringify(z.toJSONSchema(ModelOutputShape)).replace(/"\$schema":"[^"]*",?/, "")).toBe(JSON.stringify(schema));
  });
});

describe("VerifiedAnswer accepts five reasons", () => {
  const base = (nc: object): VerifiedAnswer => ({ asks: [{ id: "a1", question_span: "x" }], asker_role_claim: false, claims: [], relationships: [],
    not_covered: [nc as never], status: "not_covered" });
  const item = (reason: string, extra: object = {}) => ({ ask_id: "a1", reason, handle: null, section_id: null, section_key: null, quote_fragments: null, ...extra });
  it("accepts every stored reason, including server-generated unverified", () => {
    expect(STORED_REASONS).toHaveLength(5);
    for (const r of STORED_REASONS) expect(VerifiedAnswerSchema.safeParse(base(item(r))).success, r).toBe(true);
  });
  it("rejects an unverified item that carries a handle or quote, and unknown reasons", () => {
    expect(VerifiedAnswerSchema.safeParse(base(item("unverified", { handle: "S1" }))).success).toBe(false);
    expect(VerifiedAnswerSchema.safeParse(base(item("unverified", { quote_fragments: ["abc def ghi jkl"] }))).success).toBe(false);
    expect(VerifiedAnswerSchema.safeParse(base(item("made_up"))).success).toBe(false);
  });
});

describe("parseModelOutput: malformed and adversarial replies are rejected without throwing", () => {
  const valid = () => ({ ...emptyOutput(), asks: [{ id: "a1", question_span: "x" }] });
  it("accepts a well-formed reply as a string or object", () => {
    expect(parseModelOutput(JSON.stringify(valid())).ok).toBe(true);
    expect(parseModelOutput(valid()).ok).toBe(true);
  });
  it("rejects the server-only 'unverified' reason", () => {
    const o = { ...valid(), not_covered: [{ ask_id: "a1", reason: "unverified", handle: null, quote_fragments: null }] };
    const r = parseModelOutput(o);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/not_covered\.0\.reason/);
  });
  const bad: [string, unknown][] = [
    ["invalid JSON", "{not json"], ["empty string", ""], ["markdown-fenced JSON", "```json\n{}\n```"],
    ["array root", []], ["null root", null], ["number root", 42], ["empty object", {}],
    ["missing key", (() => { const o: Record<string, unknown> = valid(); delete o.relationships; return o; })()],
    ["extra top-level key (status)", { ...valid(), status: "answered" }],
    ["extra top-level key (summary)", { ...valid(), summary: "hi" }],
    ["extra key inside a claim", { ...valid(), claims: [{ id: "c", ask_id: "a1", kind: "fact", text: "t", handle: "S1", quote_fragments: [], actor: null, template_id: null, confidence: 1 }] }],
    ["optional key omitted (actor)", { ...valid(), claims: [{ id: "c", ask_id: "a1", kind: "fact", text: "t", handle: "S1", quote_fragments: [], template_id: null }] }],
    ["unknown claim kind", { ...valid(), claims: [{ id: "c", ask_id: "a1", kind: "opinion", text: "t", handle: "S1", quote_fragments: [], actor: null, template_id: null }] }],
    ["unknown relationship type", { ...valid(), relationships: [{ ask_id: "a1", type: "agreement", sources: [] }] }],
    ["wrong type: asker_role_claim string", { ...valid(), asker_role_claim: "true" }],
    ["wrong type: fragments string", { ...valid(), claims: [{ id: "c", ask_id: "a1", kind: "fact", text: "t", handle: "S1", quote_fragments: "abc", actor: null, template_id: null }] }],
    ["wrong type: handle number", { ...valid(), claims: [{ id: "c", ask_id: "a1", kind: "fact", text: "t", handle: 1, quote_fragments: [], actor: null, template_id: null }] }],
    ["more than 4 asks", { ...valid(), asks: Array.from({ length: 5 }, (_, i) => ({ id: `a${i}`, question_span: "x" })) }],
    ["more than 10 claims", { ...valid(), claims: Array.from({ length: 11 }, (_, i) => ({ id: `c${i}`, ask_id: "a1", kind: "fact", text: "t", handle: "S1", quote_fragments: [], actor: null, template_id: null })) }],
    ["prototype pollution attempt", JSON.parse('{"__proto__": {"polluted": true}, "asks": [], "asker_role_claim": false, "claims": [], "relationships": [], "not_covered": []}')],
  ];
  for (const [name, input] of bad) {
    it(`rejects ${name}`, () => {
      const r = parseModelOutput(input);
      expect(r.ok, name).toBe(false);
    });
  }
  it("does not pollute Object.prototype", () => {
    parseModelOutput('{"__proto__": {"polluted": true}}');
    expect(({} as J).polluted).toBeUndefined();
  });
  it("accepts an empty asks array (the single-ask fallback handles it in verification)", () => {
    expect(parseModelOutput(emptyOutput()).ok).toBe(true);
  });
});
