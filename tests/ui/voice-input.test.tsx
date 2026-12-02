import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Composer from "@/components/Composer";

// A fake browser SpeechRecognition (jsdom has none): the test drives its events.
class FakeRec {
  static all: FakeRec[] = [];
  static failStart = false;
  lang = ""; continuous = true; interimResults = false; maxAlternatives = 0;
  onresult: ((e: unknown) => void) | null = null; onerror: ((e: { error: string }) => void) | null = null; onend: (() => void) | null = null;
  start = vi.fn(() => { if (FakeRec.failStart) throw new Error("InvalidStateError"); }); stop = vi.fn(() => { this.onend?.(); }); abort = vi.fn();
  constructor() { FakeRec.all.push(this); }
  say(parts: { t: string; final: boolean }[]) { this.onresult?.({ results: parts.map((p) => Object.assign([{ transcript: p.t }], { isFinal: p.final })) }); }
}
const rec = () => FakeRec.all[FakeRec.all.length - 1];
const box = () => screen.getByLabelText(/Ask a question about the Harbor/) as HTMLTextAreaElement;
const mic = () => screen.getByTestId("voice-button");
const status = () => screen.getByTestId("voice-status");
const install = () => { (window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = FakeRec; };
const uninstall = () => { delete (window as unknown as Record<string, unknown>).SpeechRecognition; delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition; };

beforeEach(() => { FakeRec.all = []; FakeRec.failStart = false; });
afterEach(() => uninstall());

describe("voice input: support and privacy", () => {
  it("is hidden with a plain notice when the browser has no speech recognition, and typing still works", async () => {
    uninstall();
    const onSend = vi.fn();
    render(<Composer pending={false} onSend={onSend} />);
    expect(screen.queryByTestId("voice-button")).toBeNull();
    expect(await screen.findByTestId("voice-unsupported")).toHaveTextContent(/isn't available in this browser/);
    await userEvent.setup().type(box(), "typed question{Enter}");
    expect(onSend).toHaveBeenCalledWith("typed question");
  });
  it("shows the button and the privacy notice (audio may go to the browser vendor) when supported, also via the webkit prefix", async () => {
    uninstall(); (window as unknown as { webkitSpeechRecognition: unknown }).webkitSpeechRecognition = FakeRec;
    render(<Composer pending={false} onSend={vi.fn()} />);
    expect(await screen.findByTestId("voice-button")).toHaveAttribute("aria-label", "Start voice input");
    expect(screen.getByTestId("voice-privacy")).toHaveTextContent(/may send audio to the browser vendor's speech service/);
  });
});

describe("voice input: listening and transcription", () => {
  beforeEach(() => install());
  it("starts with the browser language when English (else en-US), reports the listening state, and stops again", async () => {
    vi.spyOn(window.navigator, "language", "get").mockReturnValue("en-GB");
    render(<Composer pending={false} onSend={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("voice-button"));
    expect(rec().start).toHaveBeenCalledTimes(1);
    expect(rec().lang).toBe("en-GB"); expect(rec().interimResults).toBe(true); expect(rec().continuous).toBe(false);
    expect(mic()).toHaveAttribute("aria-pressed", "true"); expect(mic()).toHaveAttribute("aria-label", "Stop voice input");
    expect(status()).toHaveTextContent(/Listening/);
    fireEvent.click(mic());
    expect(rec().stop).toHaveBeenCalledTimes(1);
    expect(mic()).toHaveAttribute("aria-pressed", "false"); expect(status()).not.toHaveTextContent(/Listening/);
    vi.restoreAllMocks();
  });
  it("falls back to en-US for a non-English browser language", async () => {
    vi.spyOn(window.navigator, "language", "get").mockReturnValue("fr-FR");
    render(<Composer pending={false} onSend={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("voice-button"));
    expect(rec().lang).toBe("en-US");
    vi.restoreAllMocks();
  });
  it("shows interim text while listening, commits the final text, and never sends by itself", async () => {
    const onSend = vi.fn();
    render(<Composer pending={false} onSend={onSend} />);
    fireEvent.click(await screen.findByTestId("voice-button"));
    act(() => rec().say([{ t: "what time", final: false }]));
    expect(box().value).toBe("what time");
    act(() => rec().say([{ t: "what time is check in", final: false }]));
    expect(box().value).toBe("what time is check in");
    act(() => rec().say([{ t: "what time is check in", final: true }]));
    act(() => rec().onend?.());
    expect(box().value).toBe("what time is check in");
    expect(mic()).toHaveAttribute("aria-pressed", "false");
    expect(onSend).not.toHaveBeenCalled();
  });
  it("preserves a typed draft and appends the transcription after it", async () => {
    render(<Composer pending={false} onSend={vi.fn()} />);
    await userEvent.setup().type(box(), "At Oak Street,");
    fireEvent.click(await screen.findByTestId("voice-button"));
    act(() => rec().say([{ t: "can a guest bring two dogs", final: true }]));
    expect(box().value).toBe("At Oak Street, can a guest bring two dogs");
  });
  it("preserves the draft when nothing is recognized", async () => {
    render(<Composer pending={false} onSend={vi.fn()} />);
    await userEvent.setup().type(box(), "my draft");
    fireEvent.click(await screen.findByTestId("voice-button"));
    act(() => rec().onerror?.({ error: "no-speech" }));
    act(() => rec().onend?.());
    expect(box().value).toBe("my draft");
    expect(status()).toHaveTextContent(/No speech was heard/);
  });
  it("enforces the 2,000-character limit on transcribed text and never cuts the draft", async () => {
    render(<Composer pending={false} onSend={vi.fn()} initialText={"a".repeat(1990)} />);
    fireEvent.click(await screen.findByTestId("voice-button"));
    act(() => rec().say([{ t: "b".repeat(100), final: true }]));
    expect([...box().value].length).toBe(2000);
    expect(box().value.startsWith("a".repeat(1990))).toBe(true);
    fireEvent.click(mic()); fireEvent.click(mic());
    act(() => rec().say([{ t: "more", final: true }]));
    expect([...box().value].length).toBe(2000);
  });
  it("typing while listening ends dictation and keeps the typed text", async () => {
    render(<Composer pending={false} onSend={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("voice-button"));
    act(() => rec().say([{ t: "hello", final: false }]));
    fireEvent.change(box(), { target: { value: "hello there" } });
    expect(rec().abort).toHaveBeenCalled();
    expect(mic()).toHaveAttribute("aria-pressed", "false");
    act(() => rec().say([{ t: "late result", final: true }]));
    expect(box().value).toBe("hello there");
  });
});

describe("voice input: errors, accessibility and cleanup", () => {
  beforeEach(() => install());
  it.each([
    ["not-allowed", /Microphone access was denied/], ["service-not-allowed", /Microphone access was denied/], ["audio-capture", /No microphone was found/],
    ["no-speech", /No speech was heard/], ["network", /needs a network connection/], ["bad-grammar", /stopped because of an error/],
  ])("announces %s in the status region and returns to idle", async (code, text) => {
    render(<Composer pending={false} onSend={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("voice-button"));
    act(() => rec().onerror?.({ error: code })); act(() => rec().onend?.());
    expect(status()).toHaveTextContent(text);
    expect(status()).toHaveAttribute("aria-live", "polite");
    expect(mic()).toHaveAttribute("aria-pressed", "false");
  });
  it("shows nothing for a deliberate abort, and a start failure is reported", async () => {
    render(<Composer pending={false} onSend={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("voice-button"));
    act(() => rec().onerror?.({ error: "aborted" })); act(() => rec().onend?.());
    expect(status()).toHaveTextContent(/^$/);
    FakeRec.failStart = true;
    fireEvent.click(mic());
    expect(status()).toHaveTextContent(/stopped because of an error/);
    expect(mic()).toHaveAttribute("aria-pressed", "false");
  });
  it("clears an earlier error when listening starts again", async () => {
    render(<Composer pending={false} onSend={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("voice-button"));
    act(() => rec().onerror?.({ error: "network" })); act(() => rec().onend?.());
    fireEvent.click(mic());
    expect(status()).not.toHaveTextContent(/network/);
  });
  it("stops recognition on submit and still sends the text", async () => {
    const onSend = vi.fn();
    render(<Composer pending={false} onSend={onSend} />);
    fireEvent.click(await screen.findByTestId("voice-button"));
    act(() => rec().say([{ t: "pet fee", final: true }]));
    fireEvent.submit(box().closest("form")!);
    expect(rec().abort).toHaveBeenCalled();
    expect(onSend).toHaveBeenCalledWith("pet fee");
    expect(box().value).toBe("");
    expect(mic()).toHaveAttribute("aria-pressed", "false");
  });
  it("stops recognition when a turn becomes pending, and disables the button while pending", async () => {
    const { rerender } = render(<Composer pending={false} onSend={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("voice-button"));
    rerender(<Composer pending onSend={vi.fn()} />);
    expect(rec().abort).toHaveBeenCalled();
    expect(mic()).toHaveAttribute("disabled");
    expect(mic()).toHaveAttribute("aria-pressed", "false");
  });
  it("stops recognition on unmount", async () => {
    const { unmount } = render(<Composer pending={false} onSend={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("voice-button"));
    unmount();
    expect(rec().abort).toHaveBeenCalledTimes(1);
  });
});
