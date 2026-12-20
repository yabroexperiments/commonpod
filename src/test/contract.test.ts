/**
 * Contract tests for the 2026-12-20 order-form change:
 * files[] with roles · optional recipient · pre-draft validate hook ·
 * manual-fulfilment adapters. Runs offline: `fetch` is stubbed and
 * every vendor request is recorded, so the WIRE BODY is what gets
 * asserted, not a mock's return value.
 *
 *   npm test   (= tsc && node --test dist/test/)
 */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  createProvider,
  createPrintfulProvider,
  createPrintifyProvider,
  createMemoryJobSink,
  createLocalQueueProvider,
  createManualEmailProvider,
  isProviderName,
  itemFiles,
  printFileOf,
  renderJobSheet,
  PodValidationError,
  type CreateOrderDraftInput,
  type PodFileValidationReport,
  type PodOrderItem,
} from "../index";

// ---------------------------------------------------------------------
// fetch stub: records every call, answers with a canned envelope.
// ---------------------------------------------------------------------
type Recorded = { method: string; url: string; body: string | undefined };
let calls: Recorded[] = [];
const realFetch = globalThis.fetch;

function printfulOk(result: unknown) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ code: 200, result }),
  } as unknown as Response;
}
function printifyOk(body: unknown) {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

beforeEach(() => {
  calls = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push({
      method: init?.method ?? "GET",
      url: u,
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    if (u.includes("printful")) {
      if (u.endsWith("/orders?confirm=false")) {
        return printfulOk({ id: 4242, status: "draft", costs: { currency: "USD", total: "12.34" } });
      }
      return printfulOk({ id: 4242, status: "draft" });
    }
    // printify
    if (u.endsWith("/shops.json")) return printifyOk([{ id: 77, title: "shop" }]);
    if (u.endsWith("/orders.json")) return printifyOk({ id: "pfy-1" });
    return printifyOk({ id: "pfy-1", status: "on-hold", total_price: 1234 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const recipient = {
  name: "EDIT ME before confirming",
  address1: "1 Placeholder St",
  city: "Los Angeles",
  stateCode: "CA",
  countryCode: "US",
  zip: "90001",
};
const PRINT = "https://example.test/originals/abc.png?sig=1";

/** The exact item furrybooth's pod-draft.ts builds today. */
function legacyItem(): PodOrderItem {
  return {
    productId: 19,
    variantId: 1320,
    printProviderId: undefined,
    quantity: 1,
    printFileUrl: PRINT,
    name: "FurryBooth Mug — Mochi",
    retailPrice: "39.95",
  };
}
function legacyInput(items: PodOrderItem[] = [legacyItem()]): CreateOrderDraftInput {
  return {
    externalId: "order-uuid-1",
    recipient,
    items,
    note: "FurryBooth draft — verify address + artwork before confirming.",
  };
}

// ---------------------------------------------------------------------
// files helpers
// ---------------------------------------------------------------------
test("itemFiles: printFileUrl becomes one print file; files[] wins; neither throws", () => {
  assert.deepEqual(itemFiles(legacyItem()), [{ url: PRINT, role: "print" }]);
  const both: PodOrderItem = {
    ...legacyItem(),
    files: [{ url: "https://x/new.png", role: "print" }],
  };
  assert.deepEqual(itemFiles(both), [{ url: "https://x/new.png", role: "print" }]);
  assert.throws(
    () => itemFiles({ variantId: 1, quantity: 1 }),
    /neither files\[\] nor printFileUrl/,
  );
});

test("printFileOf: exactly one print file, or throw before any request", () => {
  assert.equal(printFileOf(legacyItem(), "printful"), PRINT);
  assert.throws(
    () =>
      printFileOf(
        { variantId: 1, quantity: 1, files: [{ url: "a", role: "print" }, { url: "b", role: "print" }] },
        "printful",
      ),
    /exactly one file with role "print" \(got 2\)/,
  );
  assert.throws(
    () => printFileOf({ variantId: 1, quantity: 1, files: [{ url: "p", role: "preview" }] }, "printful"),
    /\(got 0\)/,
  );
});

// ---------------------------------------------------------------------
// Printful wire payload
// ---------------------------------------------------------------------
test("printful: printFileUrl and files[{print}] produce the SAME wire body; extra roles are not sent", async () => {
  const pod = createPrintfulProvider({ apiKey: "k", apiBase: "https://printful.test" });

  await pod.createOrderDraft(legacyInput());
  const legacyBody = calls[0]!.body!;

  calls = [];
  const filesItem: PodOrderItem = { ...legacyItem(), printFileUrl: undefined, files: [{ url: PRINT, role: "print" }] };
  await pod.createOrderDraft(legacyInput([filesItem]));
  const filesBody = calls[0]!.body!;

  calls = [];
  const withPreview: PodOrderItem = {
    ...filesItem,
    files: [
      { url: PRINT, role: "print", filename: "mug.png" },
      { url: "https://example.test/preview.jpg", role: "preview" },
    ],
  };
  await pod.createOrderDraft(legacyInput([withPreview]));
  const previewBody = calls[0]!.body!;

  assert.equal(filesBody, legacyBody, "files[{print}] must equal printFileUrl byte for byte");
  assert.equal(previewBody, legacyBody, "non-print roles must not change the Printful body");
  assert.equal(calls[0]!.url, "https://printful.test/orders?confirm=false");
  assert.equal(calls[0]!.method, "POST");
  const parsed = JSON.parse(legacyBody) as { items: Array<{ files: Array<{ url: string }> }> };
  assert.deepEqual(parsed.items[0]!.files, [{ url: PRINT }]);

  // Negative control: the comparator must SEE a difference when there is one.
  calls = [];
  await pod.createOrderDraft(legacyInput([{ ...legacyItem(), retailPrice: "39.96" }]));
  assert.notEqual(calls[0]!.body, legacyBody, "negative control: a changed field must change the body");
});

test("printful: no recipient → throws before any request", async () => {
  const pod = createPrintfulProvider({ apiKey: "k", apiBase: "https://printful.test" });
  const input = legacyInput();
  delete input.recipient;
  await assert.rejects(pod.createOrderDraft(input), /recipient is required/);
  assert.equal(calls.length, 0, "nothing may reach the vendor");
});

test("printful: result has NO validation key without a hook (byte-identical result shape)", async () => {
  const pod = createPrintfulProvider({ apiKey: "k", apiBase: "https://printful.test" });
  const r = await pod.createOrderDraft(legacyInput());
  assert.equal(Object.prototype.hasOwnProperty.call(r, "validation"), false);
  assert.equal(r.providerOrderId, "4242");
  assert.equal(r.status, "draft");
});

// ---------------------------------------------------------------------
// Pre-draft validate hook
// ---------------------------------------------------------------------
const FAIL: PodFileValidationReport = {
  status: "fail",
  issues: [{ code: "DIMENSION_MISMATCH", severity: "fail", file: "abc.png", detail: "1024px < 2700px" }],
};
const WARN: PodFileValidationReport = {
  status: "warn",
  issues: [{ code: "LOW_DPI", severity: "warn", detail: "150 < 300" }],
};
const PASS: PodFileValidationReport = { status: "pass", issues: [] };

test("validate hook: fail aborts with PodValidationError and zero requests; reports attached", async () => {
  const pod = createPrintfulProvider({ apiKey: "k", apiBase: "https://printful.test" });
  const input = legacyInput([legacyItem(), legacyItem()]);
  let err: unknown;
  try {
    await pod.createOrderDraft(input, { validate: (_item, i) => (i === 1 ? FAIL : PASS) });
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof PodValidationError, "must be a PodValidationError");
  assert.equal(err.provider, "printful");
  assert.deepEqual(err.reports, [PASS, FAIL]);
  assert.match(err.message, /failed on 1 item\(s\) — item 1: DIMENSION_MISMATCH/);
  assert.equal(calls.length, 0, "a failed item must never reach the vendor");
});

test("validate hook: pass/warn proceed and ride along in result.validation", async () => {
  const pod = createPrintfulProvider({ apiKey: "k", apiBase: "https://printful.test" });
  const seen: number[] = [];
  const r = await pod.createOrderDraft(legacyInput([legacyItem(), legacyItem()]), {
    validate: async (_item, i) => {
      seen.push(i);
      return i === 0 ? PASS : WARN;
    },
  });
  assert.deepEqual(seen, [0, 1], "hook runs once per item, in order");
  assert.deepEqual(r.validation, [PASS, WARN]);
  assert.equal(calls.length, 1);
});

// ---------------------------------------------------------------------
// Printify
// ---------------------------------------------------------------------
test("printify: recipient required; print_areas.front is the print file; validate gate runs before shop lookup", async () => {
  const pod = createPrintifyProvider({ apiKey: "k", shopId: "77", apiBase: "https://printify.test" });
  const item: PodOrderItem = { ...legacyItem(), printProviderId: 5 };

  const noRecipient = legacyInput([item]);
  delete noRecipient.recipient;
  await assert.rejects(pod.createOrderDraft(noRecipient), /recipient is required/);
  await assert.rejects(pod.createOrderDraft(legacyInput([item]), { validate: () => FAIL }), PodValidationError);
  assert.equal(calls.length, 0);

  const r = await pod.createOrderDraft(legacyInput([item]));
  const post = calls.find((c) => c.method === "POST")!;
  const body = JSON.parse(post.body!) as { line_items: Array<{ print_areas: { front: string } }> };
  assert.equal(body.line_items[0]!.print_areas.front, PRINT);
  assert.equal(r.providerOrderId, "pfy-1");
  assert.equal(r.status, "draft");
});

// ---------------------------------------------------------------------
// Manual adapters
// ---------------------------------------------------------------------
const fixedNow = () => new Date("2026-12-20T01:02:03.000Z");
let n = 0;
const ids = () => `job-${++n}`;

test("local-queue: draft → job in sink with files+roles, no recipient, sheet renders; confirm → pending; setStatus", async () => {
  n = 0;
  const sink = createMemoryJobSink();
  const pod = createLocalQueueProvider({ sink, idFactory: ids, now: fixedNow });
  const r = await pod.createOrderDraft({
    externalId: "emb-1",
    items: [
      {
        variantId: 0,
        quantity: 1,
        name: "NV2700 刺繡 — 柴犬",
        files: [
          { url: "https://x/dog.pes", role: "stitch", filename: "dog.pes" },
          { url: "https://x/dog-preview.png", role: "preview", filename: "dog-preview.png" },
        ],
      },
    ],
    note: "test stitch-out first",
  });
  assert.equal(r.providerOrderId, "job-1");
  assert.equal(r.status, "draft");
  assert.equal(r.job.kind, "local-queue");
  assert.equal(r.job.recipient, undefined);
  assert.deepEqual(r.job.items[0]!.files.map((f) => f.role), ["stitch", "preview"]);
  assert.equal(r.job.createdAt, "2026-12-20T01:02:03.000Z");
  const sheet = r.job.jobSheet;
  assert.match(sheet, /^工單 job-1\n訂單編號：emb-1\n/);
  assert.match(sheet, /- \[stitch\] dog\.pes\n/);
  assert.match(sheet, /收件人：無（自取／自家機台）/);
  assert.match(sheet, /備註：test stitch-out first\n$/);
  assert.equal(calls.length, 0, "manual adapters never call out");

  const stored = await sink.get("job-1");
  assert.deepEqual(stored, r.job, "what the app reads back is what was written");

  const confirmed = await pod.confirmOrder!("job-1");
  assert.equal(confirmed.status, "pending");
  assert.match(confirmed.job.jobSheet, /狀態：pending/);
  const done = await pod.setStatus("job-1", "fulfilled");
  assert.equal((await pod.getOrder("job-1")).status, "fulfilled");
  assert.equal(done.job.updatedAt, "2026-12-20T01:02:03.000Z");
  await assert.rejects(pod.getOrder("nope"), /not found in sink/);
});

test("manual-email: legacy printFileUrl item + recipient renders an address block; validate gate applies", async () => {
  n = 0;
  const sink = createMemoryJobSink();
  const pod = createManualEmailProvider({ sink, idFactory: ids, now: fixedNow, lang: "en" });
  await assert.rejects(pod.createOrderDraft(legacyInput(), { validate: () => FAIL }), PodValidationError);
  assert.equal(sink.jobs.size, 0, "a failed draft writes nothing");

  const r = await pod.createOrderDraft(legacyInput(), { validate: () => WARN });
  assert.deepEqual(r.validation, [WARN]);
  assert.deepEqual(r.job.items[0]!.files, [{ url: PRINT, role: "print" }]);
  assert.match(r.job.jobSheet, /^Job sheet job-1\nOrder id：order-uuid-1\n/);
  assert.match(r.job.jobSheet, /Recipient：EDIT ME before confirming\n1 Placeholder St\nLos Angeles CA 90001 US\n/);
  assert.match(r.job.jobSheet, /Exit：manual: shop by email/);
});

test("renderJobSheet is deterministic and pure", () => {
  const base = {
    jobId: "j",
    kind: "local-queue" as const,
    externalId: "e",
    status: "draft" as const,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
    items: [{ variantId: 3, quantity: 2, files: [{ url: "u", role: "print" as const }] }],
  };
  const a = renderJobSheet(base);
  const b = renderJobSheet(base);
  assert.equal(a, b);
  assert.match(a, /1\. variant 3 × 2\n/);
  assert.ok(a.endsWith("\n"));
});

// ---------------------------------------------------------------------
// Factory + name guard
// ---------------------------------------------------------------------
test("createProvider: manual names need a sink; name guard is a CLOSED set", () => {
  assert.throws(() => createProvider("local-queue"), /JobSink is required/);
  assert.throws(() => createProvider("manual-email"), /JobSink is required/);
  const p = createProvider("local-queue", { sink: createMemoryJobSink() });
  assert.equal(p.name, "local-queue");
  for (const ok of ["printful", "printify", "manual-email", "local-queue"]) assert.equal(isProviderName(ok), true, ok);
  for (const junk of ["", "Printful", "manual", "queue", null, undefined, 1, {}]) {
    assert.equal(isProviderName(junk), false, String(junk));
  }
  assert.throws(() => createProvider("nope" as never), /unknown provider name "nope"/);
});
