import "./env";
import { appEnv } from "@/lib/env";
import { checkIndex } from "@/lib/ingest/check-index";
import { scriptAdminClient } from "./admin-client";

checkIndex(scriptAdminClient(), appEnv()).then((p) => {
  if (p.length) { console.error("check-index FAILED\n" + p.join("\n")); process.exit(1); }
  console.log("check-index OK");
}).catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
