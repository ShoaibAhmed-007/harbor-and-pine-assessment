import path from "node:path";
import { envNeedles, scan } from "./bundle-scan-lib";

// M1 exit (A10): no secret in client output. Run after `next build`.
// Fails on an exact configured secret value (client or server output) or a key-shaped string in
// client-delivered files. Output names the file and the kind of match, never the value.
const root = path.resolve(__dirname, "..");
const needles = envNeedles(process.env);
const { hits, prefixLiteralFiles } = scan({
  exactDirs: [path.join(root, ".next/server")],
  shapeDirs: [path.join(root, ".next/static"), path.join(root, "public")],
  needles,
});
console.log(`info: bare 'sb_secret_' prefix literal in ${prefixLiteralFiles} file(s); the Supabase SDK ships it for key-format checks, not a finding.`);
if (!needles.length) console.log("note: no secret env values set; only key-shape checks ran. Use synthetic canaries to test exact-value detection.");
if (hits.length) {
  for (const h of hits) console.error(`LEAK: ${path.relative(root, h.file)}: ${h.label}`);
  process.exit(1);
}
console.log(`bundle scan OK (${needles.length} exact needle(s), ${prefixLiteralFiles} prefix literal(s) ignored)`);
