#!/usr/bin/env node
/** `npm run smoke` (add `-- --offline` to skip the provider). Exit code 0 only when the reviewer answered a live probe (or, offline, when the configuration is usable). */

import { checkReviewerHealth } from "./health.js";

const offline = process.argv.includes("--offline");
const report = await checkReviewerHealth({ live: !offline });
const ok = offline ? report.category === undefined : report.available;
process.stdout.write(`SMOKE TEST (not a review, approves nothing): ${ok ? (offline ? "CONFIGURED" : "AVAILABLE") : `UNAVAILABLE [${report.category}]`}\n${JSON.stringify(report, null, 2)}\n`);
process.exitCode = ok ? 0 : 1;
