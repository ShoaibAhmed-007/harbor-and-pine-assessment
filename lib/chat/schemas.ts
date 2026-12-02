import { z } from "zod";
import { PROPERTY_IDS } from "@/lib/shared/properties";

// A10 validation: zod on every body; question at most 2000 characters. Strict objects: unknown keys (user_id,
// role, content, status, citations, ...) are rejected, so a client can never smuggle server-owned fields.
export const MAX_QUESTION_CHARS = 2000;
export const MAX_TITLE_CHARS = 120;
export const MAX_BODY_BYTES = 16 * 1024;

const noNul = (s: string) => !s.includes("\u0000");      // Postgres text cannot store NUL
const codePoints = (s: string) => [...s].length;

export const ChatRequestSchema = z.strictObject({
  question: z.string().trim().min(1, "question is required")
    .refine((s) => codePoints(s) <= MAX_QUESTION_CHARS, `question must be at most ${MAX_QUESTION_CHARS} characters`)
    .refine(noNul, "question contains an invalid character"),
  session_id: z.uuid().nullish(),
  // Retrieval scope (a canonical property id). Optional and defaulting to "all properties", so existing clients are unaffected.
  property: z.enum(PROPERTY_IDS).optional(),
});
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

export const RenameRequestSchema = z.strictObject({
  title: z.string().trim().min(1, "title is required")
    .refine((s) => codePoints(s) <= MAX_TITLE_CHARS, `title must be at most ${MAX_TITLE_CHARS} characters`)
    .refine(noNul, "title contains an invalid character"),
});

export const SessionIdSchema = z.uuid();

// Field paths and fixed messages only: never echo submitted values back.
export function issuesOf(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.slice(0, 5).map((i) => ({ path: i.path.join("."), message: i.message }));
}
