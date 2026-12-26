#!/usr/bin/env node
// Runs before `npm run deploy`. Deploying without the Access settings would
// lock everyone out, so stop here instead.
import { readFileSync } from "node:fs";

const config = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const value = (name) => config.match(new RegExp(`^\\s*"${name}"\\s*:\\s*"([^"]*)"`, "m"))?.[1] ?? "";

const problems = [];
if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(value("ACCESS_TEAM_DOMAIN"))) {
  problems.push('ACCESS_TEAM_DOMAIN must look like "https://<team>.cloudflareaccess.com"');
}
if (!/^[0-9a-f]{64}$/.test(value("ACCESS_AUD"))) {
  problems.push("ACCESS_AUD must be the Access application's 64-character AUD tag");
}

if (problems.length > 0 && process.env.SKIP_ACCESS_CHECK !== "1") {
  console.error(`Not deploying: set these in web/wrangler.jsonc, or nobody could sign in.
  - ${problems.join("\n  - ")}
Find both in Zero Trust > Access controls > Applications > (your app).
First install, before the Access application exists: SKIP_ACCESS_CHECK=1 npm run deploy`);
  process.exit(1);
}
