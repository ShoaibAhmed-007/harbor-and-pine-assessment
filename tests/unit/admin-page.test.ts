import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

// Page-level authorization: /admin renders the admin app only for an admin profile, shows a 403 notice (and renders no admin
// data) for anyone else, and sends anonymous visitors to /login. The home page passes isAdmin from the caller's own profile row.
vi.mock("server-only", () => ({}));
const redirect = vi.fn((to: string) => { throw new Error(`REDIRECT:${to}`); });
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));
const state: { claims: { sub?: string; email?: string } | null; role: string | null; roleError: boolean } = { claims: null, role: null, roleError: false };
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getClaims: async () => ({ data: state.claims ? { claims: state.claims } : null }) },
    from: (t: string) => ({ select: () => ({ eq: () => ({ single: async () => (t === "profiles"
      ? state.roleError ? { data: null, error: { message: "x" } } : { data: { role: state.role }, error: null } : { data: null, error: null }) }) }) }),
  }),
}));
beforeEach(() => { redirect.mockClear(); state.claims = null; state.role = null; state.roleError = false; });

// Visible text of a React element tree (children only; element types such as next/link are not walked).
const text = (el: unknown): string => {
  if (typeof el === "string" || typeof el === "number") return String(el);
  if (Array.isArray(el)) return el.map(text).join(" ");
  const props = (el as { props?: { children?: unknown } } | null)?.props;
  return props ? text(props.children) : "";
};

describe("/admin page", () => {
  it("sends an anonymous visitor to /login and renders nothing", async () => {
    const { default: AdminPage } = await import("@/app/admin/page");
    await expect(AdminPage()).rejects.toThrow("REDIRECT:/login?next=%2Fadmin");
  });
  it("shows a 403 notice for a signed-in non-admin and does not render the admin app", async () => {
    state.claims = { sub: "u1", email: "demo-a@example.test" }; state.role = "user";
    const { default: AdminPage } = await import("@/app/admin/page");
    const { default: AdminApp } = await import("@/components/admin/AdminApp");
    const el = (await AdminPage()) as ReactElement;
    expect(el.type).not.toBe(AdminApp);
    expect(text(el)).toContain("403 Forbidden");
  });
  it("treats a failed profile lookup as not an admin", async () => {
    state.claims = { sub: "u1" }; state.roleError = true;
    const { default: AdminPage } = await import("@/app/admin/page");
    expect(text(await AdminPage())).toContain("403 Forbidden");
  });
  it("renders the admin app for an admin", async () => {
    state.claims = { sub: "u2", email: "admin@example.test" }; state.role = "admin";
    const { default: AdminPage } = await import("@/app/admin/page");
    const { default: AdminApp } = await import("@/components/admin/AdminApp");
    const el = (await AdminPage()) as ReactElement<{ email: string }>;
    expect(el.type).toBe(AdminApp);
    expect(el.props.email).toBe("admin@example.test");
  });
});

describe("home page Admin link", () => {
  it("passes isAdmin only for an admin profile", async () => {
    const { default: Home } = await import("@/app/page");
    state.claims = { sub: "u1", email: "a@example.test" };
    state.role = "admin";
    expect(((await Home()) as ReactElement<{ isAdmin: boolean }>).props.isAdmin).toBe(true);
    state.role = "user";
    expect(((await Home()) as ReactElement<{ isAdmin: boolean }>).props.isAdmin).toBe(false);
    state.roleError = true;
    expect(((await Home()) as ReactElement<{ isAdmin: boolean }>).props.isAdmin).toBe(false);
  });
});
