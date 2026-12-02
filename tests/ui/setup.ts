import { afterEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";

// Runs after EVERY test, including failed and timed-out ones: unmount rendered trees and restore everything tests replace
// globally, so one bad test cannot leak a form, a fake clock, a stubbed fetch or a clipboard into the next.
const realFetch = globalThis.fetch;
const realClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  globalThis.fetch = realFetch;
  if (realClipboard) Object.defineProperty(navigator, "clipboard", realClipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
});
import "@testing-library/react";
import { expect } from "vitest";

// Minimal DOM matchers (no jest-dom dependency): toBeInTheDocument, toHaveTextContent, toHaveAttribute.
expect.extend({
  toBeInTheDocument(el: Element | null) { return { pass: Boolean(el && el.ownerDocument.contains(el)), message: () => "expected element to be in the document" }; },
  toHaveTextContent(el: Element, text: string | RegExp) {
    const got = el?.textContent ?? "";
    const pass = typeof text === "string" ? got.includes(text) : text.test(got);
    return { pass, message: () => `expected "${got}" to contain ${String(text)}` };
  },
  toHaveAttribute(el: Element, name: string, value?: string) {
    const got = el?.getAttribute(name);
    return { pass: value === undefined ? got !== null : got === value, message: () => `expected attribute ${name}=${value ?? "(any)"} but got ${got}` };
  },
});
declare module "vitest" {
  interface Matchers<R extends void | Promise<void> = void | Promise<void>, T = unknown> {
    toBeInTheDocument(): R; toHaveTextContent(t: string | RegExp): R; toHaveAttribute(n: string, v?: string): R;
    _ui_unused?: T;
  }
}
