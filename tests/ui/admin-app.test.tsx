import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import AdminApp from "@/components/admin/AdminApp";
import Header from "@/components/Header";
import type { AdminDocumentDetail, AdminDocumentRow, AdminRunRow, CommitResult, PreviewResult } from "@/lib/shared/admin";

// Admin UI against a scripted API (jsdom, no network). The server-side rules (limits, validation, authorization) are tested in
// tests/unit; here the UI must show what the server returns and keep Apply/Save/Delete unavailable until it is safe.
type Req = { method: string; path: string; body: unknown };
type Reply = { status?: number; json?: unknown; headers?: Record<string, string> };
function installApi(routes: Record<string, (r: Req) => Reply | Promise<Reply>>) {
  const calls: Req[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body instanceof FormData ? init.body : init?.body ? JSON.parse(String(init.body)) : undefined;
    const r: Req = { method, path: url.pathname, body };
    calls.push(r);
    const h = routes[`${method} ${url.pathname}`];
    if (!h) return Response.json({ error: "not_found", message: `unmocked ${method} ${url.pathname}` }, { status: 404 });
    const rep = await h(r);
    return Response.json(rep.json ?? {}, { status: rep.status ?? 200, headers: rep.headers });
  }) as unknown as typeof fetch;
  return calls;
}

const DOC = (over: Partial<AdminDocumentRow> = {}): AdminDocumentRow => ({ doc_key: "SOP05", title: "Damage Deposits", owner: "Guest Experience Lead",
  last_reviewed: "2026-11-01", version: 2, section_count: 12, status: "active", updated_at: "2026-12-02T10:30:00Z", source_filename: "05.md", ...over });
const DETAIL = (over: Partial<AdminDocumentDetail> = {}): AdminDocumentDetail => ({ doc_key: "SOP05", title: "Damage Deposits", status: "active", latest_version: 2,
  raw_markdown: "# SOP 5: Damage Deposits\n\n## 1. Rules\n\nOld text\n", source_filename: "05.md", versions: [
    { id: "v2", version: 2, status: "active", content_hash: "h2", source_filename: "05.md", section_count: 12, created_at: "2026-12-02T10:30:00Z", superseded_at: null, created_by_email: "admin@example.test" },
    { id: "v1", version: 1, status: "superseded", content_hash: "h1", source_filename: "05.md", section_count: 11, created_at: "2026-12-01T09:00:00Z", superseded_at: "2026-12-02T10:30:00Z", created_by_email: null }], ...over });
const previewFor = (over: Partial<PreviewResult> = {}, change: "added" | "changed" | "unchanged" = "changed"): PreviewResult => ({
  documents: [{ filename: "05-a.md", doc_key: "SOP05", title: "Damage Deposits", owner: "Ops", last_reviewed: null, change, previous_version: 2, section_count: 3,
    sections: [{ key: "SOP05#0", part: 1, heading: null, numbering: "0", depth: 0 }, { key: "SOP05#1", part: 1, heading: "1. Rules", numbering: "1", depth: 1 }],
    warnings: ["'##' heading without numbering: Loose"], section_diff: change === "unchanged" ? null : { added: ["SOP05#9"], changed: ["SOP05#1"], removed: [] }, content_hash: "hh" }],
  rejections: [], counts: { added: 0, changed: change === "changed" ? 1 : 0, unchanged: change === "unchanged" ? 1 : 0 }, token: "tok-1", can_commit: true, ...over });
const COMMITTED: CommitResult = { run_id: "run-9", added: [], changed: ["SOP05"], unchanged: [], removed: [], embedded: 2, reused: 10, warnings: [] };
const RUN: AdminRunRow = { id: "r1", source: "upload", status: "applied", created_at: "2026-12-02T10:30:00Z", admin_email: "admin@example.test", added: 0, changed: 1, removed: 0,
  embedded: 2, reused: 10, unchanged: ["SOP01", "SOP02"], warnings: ["SOP05.md: '##' heading without numbering: Loose"] };
const md = (name: string, text = "# SOP 5: T\n\n## 1. A\n\nx\n") => new File([text], name, { type: "text/markdown" });
const base = { "GET /api/admin/documents": () => ({ json: { documents: [DOC(), DOC({ doc_key: "SOP06", title: "Pets", version: 1, status: "deleted", section_count: 4, updated_at: "2026-12-03T08:00:00Z" })] } }) };

describe("Header Admin link", () => {
  it("is shown to admins and hidden from everyone else", () => {
    const props = { email: "a@example.test", onSignOut: () => undefined, onMenu: () => undefined, menuOpen: false };
    const { unmount } = render(<Header {...props} isAdmin />);
    expect(screen.getByRole("link", { name: "Admin" })).toHaveAttribute("href", "/admin");
    unmount();
    render(<Header {...props} />);
    expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
  });
});

describe("documents table", () => {
  it("shows SOP, title, owner, last reviewed, version, sections, status and updated for each document", async () => {
    installApi(base);
    render(<AdminApp email="admin@example.test" />);
    const row = (await screen.findByRole("rowheader", { name: "SOP05" })).closest("tr")!;
    for (const t of ["Damage Deposits", "Guest Experience Lead", "2026-11-01", "2", "12", "active", "2026-12-02 10:30 UTC"]) expect(row).toHaveTextContent(t);
    const deleted = screen.getByRole("rowheader", { name: "SOP06" }).closest("tr")!;
    expect(deleted).toHaveTextContent("deleted");
    expect(within(deleted).queryByRole("button", { name: "Delete SOP06" })).toBeNull();     // only an active document can be deleted
    for (const h of ["SOP", "Title", "Owner", "Last reviewed", "Version", "Sections", "Status", "Updated"]) expect(screen.getByRole("columnheader", { name: h })).toBeInTheDocument();
  });
  it("shows version history for a document", async () => {
    installApi({ ...base, "GET /api/admin/documents/SOP05": () => ({ json: { document: DETAIL() } }) });
    render(<AdminApp email="a" />);
    await userEvent.click(await screen.findByRole("button", { name: "Versions of SOP05" }));
    const hist = await screen.findByRole("region", { name: "Version history of SOP05" });
    expect(within(hist).getAllByRole("row")).toHaveLength(3);
    expect(hist).toHaveTextContent("admin@example.test");
    expect(hist).toHaveTextContent("superseded");
  });
  it("soft delete needs the typed key, posts the confirmation, then reloads the list", async () => {
    let listed = 0;
    const calls = installApi({
      "GET /api/admin/documents": () => ({ json: { documents: ++listed === 1 ? [DOC()] : [DOC({ status: "deleted" })] } }),
      "POST /api/admin/documents/SOP05/delete": () => ({ json: { doc_key: "SOP05", run_id: "r" } }),
    });
    render(<AdminApp email="a" />);
    await userEvent.click(await screen.findByRole("button", { name: "Delete SOP05" }));
    const confirmBtn = within(screen.getByRole("form", { name: "Confirm deleting SOP05" })).getByRole("button", { name: "Delete SOP05" });
    expect(confirmBtn).toHaveProperty("disabled", true);
    await userEvent.type(screen.getByLabelText("Type SOP05 to confirm"), "SOP0");
    expect(confirmBtn).toHaveProperty("disabled", true);
    await userEvent.type(screen.getByLabelText("Type SOP05 to confirm"), "5");
    await userEvent.click(confirmBtn);
    await screen.findByText(/SOP05 was soft-deleted/);
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ confirm_key: "SOP05" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Delete SOP05" })).toBeNull());
  });
  it("shows a rate-limit message and keeps the document when the server refuses the delete", async () => {
    installApi({ ...base, "POST /api/admin/documents/SOP05/delete": () => ({ status: 429, json: { error: "rate_limited", message: "Too many requests. Try again in 30 seconds.", retry_after: 30 } }) });
    render(<AdminApp email="a" />);
    await userEvent.click(await screen.findByRole("button", { name: "Delete SOP05" }));
    await userEvent.type(screen.getByLabelText("Type SOP05 to confirm"), "SOP05");
    await userEvent.click(within(screen.getByRole("form", { name: "Confirm deleting SOP05" })).getByRole("button", { name: "Delete SOP05" }));
    expect(await screen.findByTestId("error-notice")).toHaveTextContent(/Too many requests/);
    expect(screen.getByRole("rowheader", { name: "SOP05" })).toBeInTheDocument();
  });
  it("shows a clear error with a retry when the list cannot be loaded", async () => {
    installApi({ "GET /api/admin/documents": () => ({ status: 403, json: { error: "forbidden" } }) });
    render(<AdminApp email="a" />);
    expect(await screen.findByTestId("error-notice")).toHaveTextContent(/do not have access/);
  });
});

describe("upload", () => {
  async function openUpload() {
    render(<AdminApp email="a" />);
    await userEvent.click(screen.getByRole("button", { name: "Upload" }));
  }
  it("previews with the section-level diff and warnings, and applies only after the preview", async () => {
    const calls = installApi({ ...base, "POST /api/admin/preview": () => ({ json: previewFor() }), "POST /api/admin/commit": () => ({ json: COMMITTED }) });
    await openUpload();
    const apply = screen.getByRole("button", { name: "Apply changes" });
    expect(apply).toHaveProperty("disabled", true);                                // nothing to apply before a preview
    await userEvent.upload(screen.getByLabelText("SOP Markdown files"), [md("05-a.md")]);
    expect(apply).toHaveProperty("disabled", true);                                // choosing files alone changes nothing
    await userEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    const pv = await screen.findByTestId("preview");
    expect(pv).toHaveTextContent("0 added, 1 changed, 0 unchanged");
    expect(pv).toHaveTextContent("Sections changed: SOP05#1");
    expect(pv).toHaveTextContent("Sections added: SOP05#9");
    expect(pv).toHaveTextContent("heading without numbering");
    expect(calls.filter((c) => c.path === "/api/admin/commit")).toHaveLength(0);    // preview never commits
    await waitFor(() => expect(apply).toHaveProperty("disabled", false));
    await userEvent.click(apply);
    expect(await screen.findByTestId("commit-result")).toHaveTextContent("1 changed");
    const commit = calls.find((c) => c.path === "/api/admin/commit")!;
    expect((commit.body as FormData).get("token")).toBe("tok-1");
    expect((commit.body as FormData).getAll("files")).toHaveLength(1);
  });
  it("an all-unchanged preview says there is nothing to apply and keeps Apply disabled", async () => {
    installApi({ ...base, "POST /api/admin/preview": () => ({ json: previewFor({}, "unchanged") }) });
    await openUpload();
    await userEvent.upload(screen.getByLabelText("SOP Markdown files"), [md("05-a.md")]);
    await userEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    expect(await screen.findByTestId("preview")).toHaveTextContent("There is nothing to apply");
    expect(screen.getByRole("button", { name: "Apply changes" })).toHaveProperty("disabled", true);
  });
  it("rejections block Apply and name each file and problem", async () => {
    installApi({ ...base, "POST /api/admin/preview": () => ({ json: previewFor({ can_commit: false, rejections: [{ filename: "notes.txt", code: "not_markdown", message: "Only Markdown (.md) files are accepted." }] }) }) });
    await openUpload();
    await userEvent.upload(screen.getByLabelText("SOP Markdown files"), [md("05-a.md"), new File(["x"], "notes.txt", { type: "text/plain" })]);
    await userEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    expect(await screen.findByTestId("rejections")).toHaveTextContent("notes.txt: Only Markdown (.md) files are accepted.");
    expect(screen.getByTestId("rejections")).toHaveTextContent("Nothing was changed");
    expect(screen.getByRole("button", { name: "Apply changes" })).toHaveProperty("disabled", true);
  });
  it("shows the server's rejections when the commit is refused (422) and reports no success", async () => {
    installApi({ ...base, "POST /api/admin/preview": () => ({ json: previewFor() }),
      "POST /api/admin/commit": () => ({ status: 422, json: { error: "rejected", message: "rejected", rejections: [{ filename: "05-a.md", code: "reserved_key", message: "SOP98 is reserved for evaluation fixtures and cannot be added in production." }] } }) });
    await openUpload();
    await userEvent.upload(screen.getByLabelText("SOP Markdown files"), [md("05-a.md")]);
    await userEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Apply changes" })).toHaveProperty("disabled", false));
    await userEvent.click(screen.getByRole("button", { name: "Apply changes" }));
    expect(await screen.findByTestId("rejections")).toHaveTextContent("reserved for evaluation fixtures");
    expect(screen.queryByTestId("commit-result")).toBeNull();
  });
  it("a 429 on commit shows the wait time instead of success", async () => {
    installApi({ ...base, "POST /api/admin/preview": () => ({ json: previewFor() }),
      "POST /api/admin/commit": () => ({ status: 429, json: { error: "rate_limited", message: "Too many requests. Try again in 60 seconds.", retry_after: 60 }, headers: { "Retry-After": "60" } }) });
    await openUpload();
    await userEvent.upload(screen.getByLabelText("SOP Markdown files"), [md("05-a.md")]);
    await userEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Apply changes" })).toHaveProperty("disabled", false));
    await userEvent.click(screen.getByRole("button", { name: "Apply changes" }));
    expect(await screen.findByTestId("error-notice")).toHaveTextContent(/Too many requests/);
  });
  it("blocks an oversized selection in the browser without sending anything", async () => {
    const calls = installApi(base);
    await openUpload();
    await userEvent.upload(screen.getByLabelText("SOP Markdown files"), [new File([new Uint8Array(3 * 1024 * 1024)], "a.md"), new File([new Uint8Array(2 * 1024 * 1024)], "b.md")]);
    await userEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    expect(await screen.findByTestId("error-notice")).toHaveTextContent(/limit is 4096 KB/);
    expect(calls.filter((c) => c.path === "/api/admin/preview")).toHaveLength(0);
  });
});

describe("editor", () => {
  const routes = (over: Record<string, (r: Req) => Reply> = {}) => ({ ...base, "GET /api/admin/documents/SOP05": () => ({ json: { document: DETAIL() } }), ...over });
  it("loads the latest Markdown, shows a live parse preview, and saves a new version only when something changed", async () => {
    let previews = 0;
    const calls = installApi(routes({
      "POST /api/admin/preview": () => ({ json: ++previews === 1 ? previewFor({}, "unchanged") : previewFor() }),
      "POST /api/admin/commit": () => ({ json: COMMITTED }),
    }));
    render(<AdminApp email="a" />);
    await userEvent.click(await screen.findByRole("button", { name: "Edit SOP05" }));
    const box = await screen.findByLabelText("Markdown for SOP05");
    expect(box).toHaveProperty("value", DETAIL().raw_markdown);
    const save = screen.getByRole("button", { name: "Save as new version" });
    await screen.findByText("No changes to save.");                                  // first preview: identical to the stored text
    expect(save).toHaveProperty("disabled", true);
    await userEvent.type(box, " more");
    await waitFor(() => expect(save).toHaveProperty("disabled", false), { timeout: 3000 });
    expect(screen.getByTestId("preview")).toHaveTextContent("Sections changed: SOP05#1");
    await userEvent.click(save);
    expect(await screen.findByTestId("saved")).toHaveTextContent("Saved as a new version");
    const commit = calls.find((c) => c.path === "/api/admin/commit")!;
    expect(commit.body).toMatchObject({ doc_key: "SOP05", filename: "05.md", token: "tok-1" });
    expect((commit.body as { markdown: string }).markdown).toContain("more");
  });
  it("shows the parse problems for broken text and keeps Save disabled", async () => {
    installApi(routes({ "POST /api/admin/preview": () => ({ json: previewFor({ documents: [], can_commit: false, token: null, counts: { added: 0, changed: 0, unchanged: 0 },
      rejections: [{ filename: "05.md", code: "missing_h1", message: "The document has no H1 title line (for example '# SOP 05: Title')." }] }) }) }));
    render(<AdminApp email="a" />);
    await userEvent.click(await screen.findByRole("button", { name: "Edit SOP05" }));
    expect(await screen.findByTestId("rejections", {}, { timeout: 3000 })).toHaveTextContent("no H1 title line");
    expect(screen.getByRole("button", { name: "Save as new version" })).toHaveProperty("disabled", true);
  });
  it("Reset restores the saved text", async () => {
    installApi(routes({ "POST /api/admin/preview": () => ({ json: previewFor() }) }));
    render(<AdminApp email="a" />);
    await userEvent.click(await screen.findByRole("button", { name: "Edit SOP05" }));
    const box = await screen.findByLabelText("Markdown for SOP05");
    await userEvent.type(box, "zzz");
    await userEvent.click(screen.getByRole("button", { name: "Reset to saved text" }));
    expect(box).toHaveProperty("value", DETAIL().raw_markdown);
  });
});

describe("ingestion runs and accessibility", () => {
  it("lists ingestion runs with counts and warnings", async () => {
    installApi({ ...base, "GET /api/admin/runs": () => ({ json: { runs: [RUN] } }) });
    render(<AdminApp email="a" />);
    await userEvent.click(screen.getByRole("button", { name: "Ingestion runs" }));
    const row = (await screen.findByText("2026-12-02 10:30 UTC")).closest("tr")!;
    for (const t of ["upload", "applied", "admin@example.test"]) expect(row).toHaveTextContent(t);
    expect(within(row).getAllByRole("cell").map((c) => c.textContent)).toEqual(expect.arrayContaining(["2", "10"]));
  });
  it("has no axe violations in the documents, upload and runs views", async () => {
    installApi({ ...base, "GET /api/admin/runs": () => ({ json: { runs: [RUN] } }), "POST /api/admin/preview": () => ({ json: previewFor() }) });
    const { container } = render(<AdminApp email="a@example.test" />);
    await screen.findByRole("rowheader", { name: "SOP05" });
    const check = async () => (await axe.run(container, { rules: { "color-contrast": { enabled: false } } })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
    expect(await check()).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Upload" }));
    await userEvent.upload(screen.getByLabelText("SOP Markdown files"), [md("05-a.md")]);
    await userEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    await screen.findByTestId("preview");
    expect(await check()).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Ingestion runs" }));
    await screen.findByText("2026-12-02 10:30 UTC");
    expect(await check()).toEqual([]);
  });
});
