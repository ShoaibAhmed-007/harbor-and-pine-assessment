import { assertSafeTestTarget } from "./target-guard";

// Vitest setup file for the rls and integration projects: runs before every test file, so even a test that never calls
// clients() cannot run against an unidentified or production target. A throw here fails the whole file.
assertSafeTestTarget(process.env);
