import { loadEnvFile } from "./load-env";

// Side-effect import: put `import "./env";` FIRST in a script so its environment is ready before anything else is evaluated.
// Reports on stderr, counts only (never names or values). A bad explicit file is a one-line error, not a stack trace.
try {
  const r = loadEnvFile();
  if (r.file) console.error(`env: ${r.loaded} variable(s) loaded from ${r.file}; ${r.keptFromEnvironment} already set in the environment were kept`);
  for (const w of r.warnings) console.error(`env warning: ${w}`);
} catch (e) {
  console.error(`env: ${e instanceof Error ? e.message : "could not load the env file"}`);
  process.exit(1);
}
