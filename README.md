# commonpod

Provider-agnostic **print-on-demand** integration for the
yabroexperiments portfolio. Lets an application create and track POD
fulfillment orders behind one `PodProvider` interface, so switching or
adding providers never touches product code.

Sibling packages: [`commonpayment`](https://github.com/yabroexperiments/commonpayment)
(Taiwan payment aggregators) · [`commongenerator`](https://github.com/yabroexperiments/commongenerator)
(AI image generation engine).

## Why

FurryBooth (English/international market) fulfills via **Printful**.
A Traditional-Chinese FurryBooth at `hahadoggo.com/booth` is a likely
future spin-up, and Printful's Asia coverage/economics may not fit —
candidates from the 2026-05 POD research include 巨茂 / 理想 / Doabag.
One interface now means a future Asia adapter is a single new file,
and each app picks its provider via its own settings/env.

## Providers

| Name | Status | Credentials |
|---|---|---|
| `printful` | ✅ v1 | `PRINTFUL_API_KEY` env (catalog lookups work keyless) |
| `printify` | ✅ v1 | `PRINTIFY_API_KEY` (+ optional `PRINTIFY_SHOP_ID`; first shop auto-resolved). All endpoints need the key. |
| `manual-email` | ✅ 2026-12-20 | none — a Taiwan shop with no API. The adapter writes a job + job sheet to the `JobSink` you inject; **your app sends the email.** |
| `local-queue` | ✅ 2026-12-20 | none — your own machines (embroidery, laser, 3D printer). The adapter queues the job; a local puller on the desk machine drains it. |

Provider model note: a Printful item is `(productId, variantId)`; a
Printify item is `(productId=blueprint, printProviderId, variantId)` —
set `printProviderId` on `PodOrderItem` / pass it to
`getCatalogVariant` when using Printify. API-created Printify orders
sit `on-hold` (= our `draft`) until `confirmOrder()` sends them to
production.

## Install

```bash
npm install github:yabroexperiments/commonpod
```

Bumps re-resolve `#main`; commit the updated `package-lock.json`.

## Quick start

```ts
import { createProvider } from "commonpod";

const pod = createProvider("printful");

// Validate configured catalog IDs (public endpoint, no key needed):
const variant = await pod.getCatalogVariant(19, 1320); // 11oz mug

// Create a DRAFT order (never auto-confirms):
const draft = await pod.createOrderDraft(
  {
    externalId: myOrderId,                // your ID, for cross-reference
    recipient: { name, address1, city, countryCode: "US", zip },
    items: [{
      variantId: 1320,
      quantity: 1,
      files: [{ url: signedUrl, role: "print" }],   // or legacy printFileUrl
    }],
  },
  // Optional: check each item's files against its target profile FIRST.
  // Return a commonspec validate() report; a "fail" aborts the draft
  // with PodValidationError and nothing reaches the vendor.
  { validate: async (item) => myProfile.validate(await fetchFile(item)) },
);

// Later: pod.getOrder(draft.providerOrderId) / pod.confirmOrder(...)
```

Print files must be fetchable by the provider — for private storage
buckets pass a **signed URL** (≥ a few hours TTL; 24h recommended).

## The order form (contract since 2026-12-20)

- **`items[].files[]` with a role each** — `print`, `preview`, `cutpath`,
  `stitch`, `separation`, `jobsheet`, `other`. Vendor adapters send only
  the single `print` file (Printful's wire body is byte-identical to the
  `printFileUrl` era — proven by `scripts/golden-pod-payload.mjs`);
  manual adapters carry every file into the job. `printFileUrl` still
  works and means `[{ url, role: "print" }]`.
- **`recipient` is optional** on the form. Printful / Printify throw a
  clear error without one (they ship to an address). Manual adapters
  accept its absence — a job for your own machine has no address.
- **`createOrderDraft(input, { validate })`** runs your check per item
  BEFORE anything is sent. The report shape is a structural subset of
  commonspec's `ValidationReport` (`status` + `issues[]`), so you can
  return that report as-is. No hook = today's behaviour.

## Manual fulfilment (no vendor API)

```ts
import { createProvider, type JobSink } from "commonpod";

// You own storage: implement put/get over Supabase storage, a DB table,
// a folder — anything. createMemoryJobSink() exists for tests.
const sink: JobSink = { put: async (job) => {/* … */}, get: async (id) => {/* … */} };

const queue = createProvider("local-queue", { sink });
const r = await queue.createOrderDraft({
  externalId: orderId,
  items: [{
    variantId: 0, quantity: 1, name: "NV2700 刺繡 — 柴犬",
    files: [
      { url: pesUrl, role: "stitch", filename: "dog.pes" },
      { url: previewUrl, role: "preview", filename: "dog-preview.png" },
    ],
  }],
});
// r.job is the queue manifest (flat JSON) + r.job.jobSheet (zh-TW by default)
// status: draft → confirmOrder() = a human pressed start → pending
// → setStatus(id, "inprocess" | "fulfilled") by hand; nothing to ask an API.
```

`manual-email` is the same shape for a shop reached by email: your app
attaches the files and the job sheet to an email it sends — this package
never sends anything outward.

## Tests

```
npm test        # tsc + node:test, offline (fetch is stubbed; wire bodies asserted)
node scripts/golden-pod-payload.mjs --app ../furrybooth          # byte-identity vs the consumer's pin
node scripts/golden-pod-payload.mjs --app ../furrybooth --negative   # control: must report differ>0
```

## Design rules (same as commonpayment)

- **Storage-agnostic**: the package never reads your DB/settings to
  pick a provider; adapters read only their own credential env vars.
- **Drafts by default**: `createOrderDraft` pins draft mode; confirming
  (= money + production) is always an explicit separate step.
- Raw provider responses ride along in `result.raw` for debugging —
  never branch on them in app code.
