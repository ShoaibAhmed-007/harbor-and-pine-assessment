import { describe, expect, it } from "vitest";
import { getSpeechRecognition, mergeTranscript, speechErrorMessage, speechLang, transcriptParts, type SpeechResultListLike } from "@/lib/ui/speech";

const list = (...r: { t: string; final: boolean }[]): SpeechResultListLike => Object.assign(r.map((x) => Object.assign([{ transcript: x.t }], { isFinal: x.final })), {}) as unknown as SpeechResultListLike;

describe("getSpeechRecognition", () => {
  it("returns the standard constructor, else the webkit one, else null", () => {
    class A {} class B {}
    expect(getSpeechRecognition({ SpeechRecognition: A, webkitSpeechRecognition: B })).toBe(A);
    expect(getSpeechRecognition({ webkitSpeechRecognition: B })).toBe(B);
    expect(getSpeechRecognition({})).toBeNull();
    expect(getSpeechRecognition(undefined)).toBeNull();
  });
});

describe("speechLang", () => {
  it("keeps an English browser language and falls back to en-US otherwise", () => {
    expect(speechLang("en-GB")).toBe("en-GB");
    expect(speechLang("en")).toBe("en");
    expect(speechLang("en_AU")).toBe("en-AU");
    expect(speechLang("fr-FR")).toBe("en-US");
    expect(speechLang("")).toBe("en-US");
    expect(speechLang(undefined)).toBe("en-US");
    expect(speechLang("eng-x")).toBe("en-US");
  });
});

describe("transcriptParts", () => {
  it("separates final and interim text", () => {
    expect(transcriptParts(list({ t: "when is ", final: true }, { t: "check in", final: false }))).toEqual({ final: "when is ", interim: "check in" });
    expect(transcriptParts(list())).toEqual({ final: "", interim: "" });
  });
});

describe("mergeTranscript", () => {
  it("appends to the draft with one space and never changes the draft", () => {
    expect(mergeTranscript("", "what is the fee", 2000)).toBe("what is the fee");
    expect(mergeTranscript("Hello", "world", 2000)).toBe("Hello world");
    expect(mergeTranscript("Hello ", "  world  ", 2000)).toBe("Hello world");
    expect(mergeTranscript("Hello\n", "world", 2000)).toBe("Hello\nworld");
  });
  it("keeps the draft when nothing was heard", () => {
    expect(mergeTranscript("draft", "   ", 2000)).toBe("draft");
    expect(mergeTranscript("", "", 2000)).toBe("");
  });
  it("caps the total at the limit in characters, never cutting the draft", () => {
    const draft = "a".repeat(1995);
    const out = mergeTranscript(draft, "bcdefghij", 2000);
    expect([...out].length).toBe(2000);
    expect(out.startsWith(draft)).toBe(true);
    expect(mergeTranscript("a".repeat(2000), "more", 2000)).toBe("a".repeat(2000));
    expect(mergeTranscript("a".repeat(1999), "xyz", 2000)).toBe("a".repeat(1999));   // the separator uses the last slot, so nothing is added
    expect([...mergeTranscript("", "😀".repeat(3000), 2000)].length).toBe(2000);
  });
});

describe("speechErrorMessage", () => {
  it("maps the error codes to plain messages and ignores a deliberate abort", () => {
    expect(speechErrorMessage("aborted")).toBeNull();
    expect(speechErrorMessage("not-allowed")).toMatch(/denied/);
    expect(speechErrorMessage("service-not-allowed")).toMatch(/denied/);
    expect(speechErrorMessage("audio-capture")).toMatch(/No microphone/);
    expect(speechErrorMessage("no-speech")).toMatch(/No speech/);
    expect(speechErrorMessage("network")).toMatch(/network/);
    expect(speechErrorMessage("something-new")).toMatch(/stopped because of an error/);
  });
});
