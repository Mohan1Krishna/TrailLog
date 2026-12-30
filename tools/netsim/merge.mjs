import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const dir = join(root, "docs/results");
const rows = readdirSync(dir)
  .filter((name) => name.startsWith("netsim-") && name.endsWith(".json") && name !== "netsim.json")
  .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")))
  .sort((a, b) => a.profile.localeCompare(b.profile));

writeFileSync(join(dir, "netsim.json"), JSON.stringify({ measuredAt: new Date().toISOString(), rows }, null, 2));
console.log(JSON.stringify(rows, null, 2));
