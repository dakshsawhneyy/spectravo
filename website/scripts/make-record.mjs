// npm run record -- <export.json>   (see scripts/lib/record-cli.mjs and the "Report card" part of README.md)
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runRecord } from "./lib/record-cli.mjs";

const websiteDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
process.exit(runRecord({ argv: process.argv.slice(2), websiteDir }));
