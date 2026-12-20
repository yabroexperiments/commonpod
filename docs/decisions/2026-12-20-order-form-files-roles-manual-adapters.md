# Decision record — the order form grows files-with-roles, an optional recipient, a pre-draft validate hook, and two manual adapters

**Date:** 2026-12-20 (Taipei)
**Status:** IMPLEMENTED on branch `claude/contract-files-roles`; PR open, merge is AC's call.
**Parent record (the authority):** yabro-hq
`docs/company/decisions/2026-12-19-target-profile-package-for-physical-outputs.md` §1.5 and §6.
**Consumer:** furrybooth, pinned to commonpod `e2c4e64` — unaffected until it re-pins.

## 1. What changed, in plain words

commonpod is the order desk. Until now its order form had one blank for the
picture, a required shipping address, and no check of the picture before it
went to the vendor. That form was shaped for Printful and did not fit the
products in the parent record §6: embroidery on AC's NV2700 needs a stitch
file plus a preview and has no address; a Taiwan screen-print shop has no
API and takes an email with one PDF per colour and a job sheet; laser and
3D jobs go to a folder on AC's desk.

| Change | Where | Behaviour for furrybooth today |
|---|---|---|
| `items[].files[]`, each file with a role (`print` · `preview` · `cutpath` · `stitch` · `separation` · `jobsheet` · `other`) | `src/types.ts`, `src/files.ts` | `printFileUrl` still accepted and means `[{ url, role: "print" }]`; Printful gets exactly the same body |
| `recipient` optional on the form | `src/types.ts`, `src/validation.ts` | Printful / Printify throw a clear error without one, before any request |
| `createOrderDraft(input, { validate })` | `src/validation.ts`, both vendor adapters | no hook = no change; a `fail` report throws `PodValidationError` and nothing is sent |
| `manual-email` and `local-queue` adapters | `src/manual.ts`, `src/index.ts` | new names; `createProvider(name, { sink })`; the app injects storage |

## 2. Why these shapes

- **Roles, not positions.** The exit decides which file it wants: Printful
  takes the one `print` file; the local queue carries all of them. A role
  is the one word that lets both read the same order.
- **The validate hook takes a report, not a file.** commonpod stays free of
  commonspec and of I/O (no runtime deps, pure contract). The app runs the
  commonspec profile and hands back its `ValidationReport`; the report type
  here is a structural subset so the app returns it unchanged.
- **Manual adapters are one class, two names.** Both write a `ManualJob`
  (flat JSON: this IS the queue manifest the local puller will read) to an
  app-injected `JobSink`. The package never sends an email and never
  touches storage, so the draft-only stance of the whole portfolio holds.
- **Status is set by hand.** `draft` → `confirmOrder()` (AC pressed start)
  → `pending`; later `inprocess` / `fulfilled` via `setStatus`. There is no
  API to ask.
- **Job sheet defaults to 繁體中文** (the shops and AC read it); `lang: "en"`
  exists.

## 3. Proof that furrybooth is untouched

Merge bar for a change under a product that may charge money: golden
byte-identity against the consumer's pin, with a negative control.

- `scripts/golden-pod-payload.mjs --app ../furrybooth` compiles
  `src/{types,printful,printify}.ts` from `git show e2c4e64:…` (never a
  hand copy), points OLD and NEW at one local HTTP stub, drives both with
  the exact inputs `furrybooth/src/lib/pod-draft.ts` builds (admin
  placeholder recipient, webhook real recipient, two items, a Printify
  item) through draft → getOrder → confirm, and compares method, path,
  auth header, content-type and body bytes per request, plus the mapped
  results as JSON.
  Result 2026-12-20: `attempted=22 identical=22 differ=0`.
- `--negative` perturbs one retail price in NEW: `attempted=22 identical=19
  differ=3`, exactly the three order-POST bodies. The comparator sees a
  change when there is one.
- `npm test` (node:test, offline, stubbed `fetch`): 12/12, including
  "printFileUrl and files[{print}] produce the same wire body", "no
  recipient → zero requests", "fail report → zero requests", and the
  closed-set name guard.
- furrybooth `origin/main@07c39c8` typechecked in a detached worktree with
  `node_modules/commonpod` swapped for this branch's build: 0 errors. A
  probe importing a new export compiled against NEW and failed against
  the pinned package, proving the swap was real.

## 4. Scope — NOT examined

- No real Printful / Printify call was made; the stub answers canned
  envelopes. The vendor's acceptance of the body is unchanged by
  construction (bytes identical), not re-measured.
- No consumer re-pinned. furrybooth's bump is its own gated change.
- The local puller (desk half of `local-queue`) does not exist yet; the
  `JobSink` seam is its contract. Exposure-registry row owed when it lands.
- Printful's multi-file placements (`type: "preview"` etc.) were not
  adopted; only the `print` file is sent, as before.

## 5. Follow-ups (parent record §7)

1. Local puller tool on AC's Mac draining a `JobSink` over Supabase storage
   to a folder, with its exposure-registry row.
2. Second profile in commonspec (physical sticker sheet first).
3. furrybooth re-pin to this commonpod once merged — its own gate, run the
   golden runner again at that SHA.
