import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const h = vi.hoisted(() => ({ router: { replace: vi.fn(), refresh: vi.fn() }, next: { value: null as string | null }, signIn: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => h.router, useSearchParams: () => ({ get: (k: string) => (k === "next" ? h.next.value : null) }) }));
vi.mock("@/lib/supabase/browser", () => ({ createClient: () => ({ auth: { signInWithPassword: h.signIn } }) }));
import LoginForm from "@/app/login/login-form";

beforeEach(() => { h.router.replace.mockClear(); h.router.refresh.mockClear(); h.signIn.mockReset(); h.next.value = null; });
const fill = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(screen.getByLabelText("Email"), "demo-a@example.com");
  await user.type(screen.getByLabelText("Password"), "not-a-real-password");
};

describe("login (existing Supabase password auth; real Auth is BLOCKED, the client is mocked)", () => {
  it("signs in with the entered credentials and goes to the chat", async () => {
    h.signIn.mockResolvedValue({ error: null });
    const user = userEvent.setup();
    render(<LoginForm />);
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(h.router.replace).toHaveBeenCalledWith("/"));
    expect(h.signIn).toHaveBeenCalledWith({ email: "demo-a@example.com", password: "not-a-real-password" });
    expect(h.router.refresh).toHaveBeenCalled();
  });
  it.each([["/some/page", "/some/page"], ["//evil.example", "/"], ["https://evil.example", "/"], ["javascript:alert(1)", "/"]] as const)(
    "?next=%s redirects to %s (same-site only, no open redirects)", async (next, expected) => {
      h.signIn.mockResolvedValue({ error: null });
      h.next.value = next;
      const user = userEvent.setup();
      render(<LoginForm />);
      await fill(user);
      await user.click(screen.getByRole("button", { name: "Sign in" }));
      await waitFor(() => expect(h.router.replace).toHaveBeenCalledWith(expected));
    });
  it("shows a generic alert (no account enumeration) and stays on the page when sign-in fails", async () => {
    h.signIn.mockResolvedValue({ error: { message: "Invalid login credentials: user not found" } });
    const user = userEvent.setup();
    render(<LoginForm />);
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Sign-in failed. Check your email and password.");
    expect(alert.textContent).not.toContain("user not found");
    expect(h.router.replace).not.toHaveBeenCalled();
  });
  it("disables the button while signing in and requires both fields", async () => {
    let done!: () => void;
    h.signIn.mockReturnValue(new Promise((r) => { done = () => r({ error: null }); }));
    const user = userEvent.setup();
    render(<LoginForm />);
    expect(screen.getByLabelText("Email")).toHaveAttribute("required");
    expect(screen.getByLabelText("Password")).toHaveAttribute("required");
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.getByRole("button", { name: "Signing in…" })).toHaveAttribute("disabled");
    done();
    await waitFor(() => expect(h.router.replace).toHaveBeenCalled());
  });
});
