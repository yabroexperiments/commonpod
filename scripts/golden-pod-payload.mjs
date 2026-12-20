#!/usr/bin/env node
/**
 * Golden proof: the vendor adapters in THIS tree send the SAME wire
 * requests as the commonpod a consumer is pinned to.
 *
 * OLD = `src/{types,printful,printify}.ts` taken straight from
 *       `git show <ref>:…` (default: the SHA furrybooth's package.json
 *       pins, else origin/main) and compiled with tsc into a scratch
 *       dir — never a hand-edited copy.
 * NEW = this package's built `dist/`.
 *
 * Both are pointed at ONE local HTTP stub (the adapters already take an
 * injectable `apiBase`), driven with the exact inputs furrybooth's
 * `src/lib/pod-draft.ts` builds (placeholder-recipient admin path, real-
 * recipient webhook path) plus a Printify item, and every recorded
 * request is compared: method, path, auth header, content-type, BODY
 * BYTES. The mapped results are compared as JSON too.
 *
 * Prints per-check PASS/FAIL and a final
 *   attempted=N identical=A differ=B
 * line; exits non-zero on any difference.
 *
 * Usage:
 *   node scripts/golden-pod-payload.mjs [--app <furrybooth checkout>] [--ref <sha>]
 *        [--work <scratch dir>] [--negative]
 *
 * `--negative` is the control: NEW is driven with a deliberately
 * perturbed input and the run must report differ>0 (exit 0 iff it does).
 */
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const PKG = resolve(here, "..");
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => {
    if (a.startsWith("--")) acc.push([a.slice(2), arr[i + 1]?.startsWith("--") || arr[i + 1] === undefined ? "true" : arr[i + 1]]);
    return acc;
  }, []),
);
const NEGATIVE = args.negative === "true";
const WORK = resolve(args.work ?? join(tmpdir(), `golden-pod-${process.pid}`));

// ---------------------------------------------------------------------
// 0. Which commonpod is the consumer on?
// ---------------------------------------------------------------------
let REF = args.ref;
if (!REF && args.app) {
  const pj = JSON.parse(readFileSync(join(resolve(args.app), "package.json"), "utf8"));
  const spec = pj.dependencies?.commonpod ?? "";
  const m = spec.match(/#([0-9a-f]{7,40})$/);
  if (m) REF = m[1];
}
REF ??= "origin/main";
const refSha = execFileSync("git", ["-C", PKG, "rev-parse", REF], { encoding: "utf8" }).trim();

// ---------------------------------------------------------------------
// 1. Materialise OLD from git and compile it.
// ---------------------------------------------------------------------
const OLD = join(WORK, "old");
rmSync(OLD, { recursive: true, force: true });
mkdirSync(join(OLD, "src"), { recursive: true });
const OLD_FILES = ["types.ts", "printful.ts", "printify.ts"];
const blobs = {};
for (const f of OLD_FILES) {
  writeFileSync(
    join(OLD, "src", f),
    execFileSync("git", ["-C", PKG, "show", `${REF}:src/${f}`], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }),
  );
  blobs[f] = execFileSync("git", ["-C", PKG, "rev-parse", `${REF}:src/${f}`], { encoding: "utf8" }).trim();
}
writeFileSync(
  join(OLD, "tsconfig.json"),
  JSON.stringify(
    {
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        lib: ["ES2022", "DOM"],
        outDir: "dist",
        rootDir: "src",
        strict: true,
        skipLibCheck: true,
        esModuleInterop: true,
        noUncheckedIndexedAccess: true,
        types: ["node"],
      },
      include: ["src/**/*"],
    },
    null,
    2,
  ),
);
mkdirSync(join(OLD, "node_modules"), { recursive: true });
symlinkSync(join(PKG, "node_modules", "@types"), join(OLD, "node_modules", "@types"), "dir");
try {
  execFileSync(join(PKG, "node_modules", ".bin", "tsc"), ["-p", join(OLD, "tsconfig.json")], { stdio: "pipe", encoding: "utf8" });
} catch (e) {
  console.error("FATAL: OLD compile failed:\n" + (e.stdout || "") + (e.stderr || ""));
  process.exit(2);
}
const requireOld = createRequire(join(OLD, "dist", "x.js"));
const oldPrintful = requireOld("./printful.js");
const oldPrintify = requireOld("./printify.js");
const NEW = await import(pathToFileURL(join(PKG, "dist", "index.js")).href);

// ---------------------------------------------------------------------
// 2. One stub vendor server; records every request.
// ---------------------------------------------------------------------
const recorded = [];
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    recorded.push({
      method: req.method,
      path: req.url,
      auth: req.headers.authorization ? "present" : "absent",
      contentType: req.headers["content-type"] ?? "",
      body,
    });
    res.setHeader("content-type", "application/json");
    const u = req.url ?? "";
    if (u.startsWith("/printful/")) {
      const result = u.endsWith("/orders?confirm=false")
        ? { id: 4242, status: "draft", dashboard_url: "https://www.printful.com/d/4242", costs: { currency: "USD", subtotal: "10.95", shipping: "4.99", tax: "0.00", total: "15.94" } }
        : u.endsWith("/confirm")
          ? { id: 4242, status: "pending" }
          : { id: 4242, status: "draft" };
      res.end(JSON.stringify({ code: 200, result }));
      return;
    }
    if (u.endsWith("/shops.json")) return res.end(JSON.stringify([{ id: 77, title: "shop" }]));
    if (u.endsWith("/orders.json")) return res.end(JSON.stringify({ id: "pfy-1" }));
    if (u.endsWith("/send_to_production.json")) return res.end(JSON.stringify({}));
    res.end(JSON.stringify({ id: "pfy-1", status: "on-hold", total_price: 1594, total_shipping: 499, total_tax: 0 }));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

// ---------------------------------------------------------------------
// 3. Inputs — exactly what furrybooth's pod-draft.ts builds.
// ---------------------------------------------------------------------
const PLACEHOLDER = { name: "EDIT ME before confirming", address1: "1 Placeholder St", city: "Los Angeles", stateCode: "CA", countryCode: "US", zip: "90001" };
const REAL = { name: "Jane Q Public", address1: "12 Elm St", address2: "Apt 4", city: "Austin", stateCode: "TX", countryCode: "US", zip: "73301", email: "jane@example.test", phone: "+1 512 555 0100" };
const PRINT = "https://project.supabase.co/storage/v1/object/sign/originals/gen-1-v2.png?token=abc";
const item = (extra = {}) => ({
  productId: 19,
  variantId: 1320,
  printProviderId: undefined,
  quantity: 1,
  printFileUrl: PRINT,
  name: "FurryBooth 11oz Mug — Mochi",
  retailPrice: "39.95",
  ...extra,
});
const CASES = [
  { label: "printful admin draft (placeholder recipient)", provider: "printful", input: { externalId: "0f3b-admin", recipient: PLACEHOLDER, items: [item()], note: "FurryBooth draft — verify address + artwork before confirming." } },
  { label: "printful webhook draft (real recipient)", provider: "printful", input: { externalId: "0f3b-paid", recipient: REAL, items: [item()], note: "FurryBooth draft — verify address + artwork before confirming." } },
  { label: "printful two items", provider: "printful", input: { externalId: "0f3b-two", recipient: REAL, items: [item(), item({ variantId: 1321, quantity: 2, retailPrice: "44.00" })] } },
  { label: "printify draft", provider: "printify", input: { externalId: "0f3b-pfy", recipient: REAL, items: [item({ printProviderId: 5 })], note: "label" } },
];

// ---------------------------------------------------------------------
// 4. Run OLD and NEW through identical calls, compare request by request.
// ---------------------------------------------------------------------
let attempted = 0, identical = 0, differ = 0;
const failures = [];
function report(label, ok, detail = "") {
  attempted++;
  ok ? identical++ : differ++;
  if (!ok) failures.push(`${label}${detail ? " — " + detail : ""}`);
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`);
}
function provider(mod, name) {
  return name === "printful"
    ? new mod.PrintfulProvider({ apiKey: "golden-key", apiBase: `${base}/printful` })
    : new mod.PrintifyProvider({ apiKey: "golden-key", shopId: "77", apiBase: `${base}/printify` });
}
function perturb(input) {
  // Negative control: a changed retail price must show up as a body diff.
  return { ...input, items: input.items.map((it, i) => (i === 0 ? { ...it, retailPrice: "39.96" } : it)) };
}
async function drive(mod, c, input) {
  const p = provider(mod, c.provider);
  const start = recorded.length;
  const results = [];
  results.push(await p.createOrderDraft(input));
  results.push(await p.getOrder(results[0].providerOrderId));
  results.push(await p.confirmOrder(results[0].providerOrderId));
  return { reqs: recorded.slice(start), results: JSON.stringify(results) };
}

console.log(`golden-pod-payload  ref=${REF}@${refSha.slice(0, 12)}  negative=${NEGATIVE}  work=${WORK}`);
for (const f of OLD_FILES) console.log(`  old ${f} blob=${blobs[f].slice(0, 12)}`);

for (const c of CASES) {
  const o = await drive({ PrintfulProvider: oldPrintful.PrintfulProvider, PrintifyProvider: oldPrintify.PrintifyProvider }, c, c.input);
  const n = await drive(NEW, c, NEGATIVE ? perturb(c.input) : c.input);
  report(`${c.label}: request count`, o.reqs.length === n.reqs.length, `${o.reqs.length} vs ${n.reqs.length}`);
  for (let i = 0; i < Math.max(o.reqs.length, n.reqs.length); i++) {
    const a = o.reqs[i], b = n.reqs[i];
    if (!a || !b) { report(`${c.label}: request #${i}`, false, `old=${a?.path} new=${b?.path}`); continue; }
    const same = a.method === b.method && a.path === b.path && a.auth === b.auth && a.contentType === b.contentType && a.body === b.body;
    let detail = `${a.method} ${a.path} body=${a.body.length}B`;
    if (!same) detail += ` OLD=${JSON.stringify(a)} NEW=${JSON.stringify(b)}`;
    report(`${c.label}: request #${i}`, same, detail);
  }
  report(`${c.label}: mapped results`, o.results === n.results, o.results === n.results ? `${o.results.length}B` : `OLD=${o.results} NEW=${n.results}`);
}

server.close();
console.log("");
if (failures.length) { console.log("DIFFERENCES:"); for (const f of failures) console.log("  - " + f); }
console.log(`attempted=${attempted} identical=${identical} differ=${differ}  ref=${REF}@${refSha.slice(0, 12)} negative=${NEGATIVE}`);
if (NEGATIVE) {
  const ok = differ > 0;
  console.log(ok ? "NEGATIVE CONTROL OK — comparator detects a changed field" : "NEGATIVE CONTROL FAILED — comparator saw no difference");
  process.exit(ok ? 0 : 1);
}
process.exit(differ === 0 ? 0 : 1);
