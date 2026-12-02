import { NextResponse } from "next/server";

// Safe JSON error responses. Shape matches requireUser's: { error: "<code>" }, plus a fixed human message.
// Nothing here ever includes a stack trace, a provider error, a prompt, raw model output or a secret.
export function apiError(status: number, code: string, message: string, extra: Record<string, unknown> = {},
  headers: Record<string, string> = {}) {
  return NextResponse.json({ error: code, message, ...extra }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}
export function apiJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// Structured, content-free logging: event name plus scalar fields. Callers must not pass questions, answers,
// prompts or provider response bodies.
export type Logger = (event: string, data: Record<string, unknown>) => void;
export const defaultLogger: Logger = (event, data) => console.log(JSON.stringify({ event, ...data }));

// Reduce an unknown error to a short, non-sensitive label for logs.
export function errLabel(e: unknown): string {
  if (e instanceof Error) return `${e.name}: ${e.message}`.slice(0, 200);
  return "non-error thrown";
}
