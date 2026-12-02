import { assertSafeTestTarget } from "./target-guard";

// Setup file for projects whose tests create persistent fixtures (reserved SOP documents, citations, superseded versions). Such rows can
// never be fully removed, so these tests must run on the local stack only. This refuses ANY remote target, hp-dev included, and cannot be
// overridden. It runs after the production guard, which already refuses unidentified and production targets.
const target = assertSafeTestTarget(process.env);
if (target.mode !== "local") {
  throw new Error("Refusing to run fixture-dependent tests: they create persistent fixtures and are LOCAL-STACK ONLY (remote-safe tests live in tests/rls/).");
}
