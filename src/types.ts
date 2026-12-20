/**
 * POD (print-on-demand) provider abstraction — sibling of
 * `commonpayment`'s PaymentProvider contract, same design stance:
 *
 *   - **Storage-agnostic.** The package never reads the host app's DB
 *     or settings to PICK a provider; the consuming app decides and
 *     calls `createProvider(name)`. Adapters read only their own
 *     credentials from env (`PRINTFUL_API_KEY`, …).
 *   - **Thin v1 surface.** Catalog lookup, draft-order creation,
 *     order read, optional confirm. Webhooks, shipping-rate quotes,
 *     and mockup generation are deliberate later additions.
 *
 * Why this exists (Albert, 2026-06-11): multiple POD providers are on
 * the horizon — Printful for FurryBooth's English/international
 * market, and potentially an Asia-region provider for a Traditional-
 * Chinese FurryBooth at hahadoggo.com/booth (candidates from the
 * 2026-05 gogo-gallery POD research: 巨茂 / 理想 / Doabag). One
 * interface keeps the product code provider-neutral.
 */

// ---------------------------------------------------------------------------
// Provider identity
// ---------------------------------------------------------------------------

/** Stable identifier per supported fulfillment provider. Persisted in
 *  consuming apps' DB/settings — keep values stable. */
export type ProviderName =
  | "printful"
  | "printify"
  /** Manual fulfilment: a Taiwan shop reached by email. The adapter
   *  writes a job (files + job sheet); the APP sends the email. */
  | "manual-email"
  /** Manual fulfilment: AC's own machines (NV2700, laser, 3D printer).
   *  The adapter writes a job to a queue; a local puller drains it. */
  | "local-queue";

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

/** Shipping recipient. Field names follow the lowest common
 *  denominator across providers (Printful's shape, which is itself the
 *  industry-standard schema). */
export interface PodRecipient {
  name: string;
  address1: string;
  address2?: string;
  city: string;
  /** State/province code where the country requires one (US/CA/AU…). */
  stateCode?: string;
  /** ISO 3166-1 alpha-2, e.g. "US", "TW", "JP". */
  countryCode: string;
  zip?: string;
  email?: string;
  phone?: string;
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

/**
 * What a file IS, so an exit can pick the right one. A Printful order
 * takes exactly one `print` file; an embroidery job carries a `stitch`
 * file plus a `preview`; a die-cut sticker carries `print` + `cutpath`;
 * a screen-print job carries one `separation` per colour.
 */
export type PodFileRole =
  | "print"
  | "preview"
  | "cutpath"
  | "stitch"
  | "separation"
  | "jobsheet"
  | "other";

export interface PodFile {
  /** Fetchable URL (signed for private buckets; ≥ hours of TTL). */
  url: string;
  role: PodFileRole;
  /** Suggested filename for exits that write files to disk (local
   *  queue, email attachments). ASCII only for machine targets. */
  filename?: string;
  mimeType?: string;
  /** Storage key the consuming app's own puller can fetch with its own
   *  credential after `url` has expired. Opaque to this package. */
  storagePath?: string;
}

export interface PodOrderItem {
  /** Provider catalog variant ID (e.g. Printful variant 1320 =
   *  11oz mug; Printify variant within a blueprint+print-provider). */
  variantId: number;
  /** Catalog product ID. Printful infers it from the variant, so it's
   *  optional there; Printify REQUIRES it (blueprint_id). */
  productId?: number;
  /** Printify-only: which print provider produces the blueprint.
   *  Printful ignores this. */
  printProviderId?: number;
  quantity: number;
  /**
   * The item's files, each with a role. Vendor adapters send only the
   * single `print` file; manual adapters carry every file into the job.
   * When omitted, `printFileUrl` is read as `[{ url, role: "print" }]`.
   */
  files?: PodFile[];
  /**
   * @deprecated Use `files: [{ url, role: "print" }]`. Kept so existing
   * consumers (furrybooth) keep working unchanged. Ignored when `files`
   * is present.
   *
   * Publicly fetchable URL of the print file. For private storage
   * (e.g. a Supabase `originals` bucket) pass a SIGNED url with
   * enough TTL for the provider to ingest it (Printful downloads
   * within minutes of order creation; 24h is comfortable).
   */
  printFileUrl?: string;
  /** Optional display name shown in the provider dashboard. */
  name?: string;
  /** Optional retail price (decimal string, e.g. "39.95") shown on
   *  packing slips where the provider supports it. */
  retailPrice?: string;
}

export interface CreateOrderDraftInput {
  /** The consuming app's own order/generation ID — stored as the
   *  provider's external_id so dashboards cross-reference. */
  externalId: string;
  /** Shipping recipient. REQUIRED by vendor adapters (Printful,
   *  Printify ship to an address — they throw without one). Optional
   *  for manual adapters: a job for your own machine has no address. */
  recipient?: PodRecipient;
  items: PodOrderItem[];
  /** Optional packing-slip / dashboard note. */
  note?: string;
}

// ---------------------------------------------------------------------------
// Pre-draft validation
// ---------------------------------------------------------------------------

/**
 * Result of checking an item's files against the product's target
 * profile BEFORE a draft is created. Structurally a subset of
 * commonspec's `ValidationReport`, so a commonspec report can be
 * returned as-is; this package deliberately does not import commonspec
 * (no runtime deps) — the consuming app runs the profile and hands the
 * report back through `CreateOrderDraftOptions.validate`.
 */
export interface PodFileValidationIssue {
  /** Stable code (e.g. "DIMENSION_MISMATCH"). */
  code: string;
  severity: "fail" | "warn";
  /** Which file, when the issue is file-specific. */
  file?: string;
  detail: string;
}

export interface PodFileValidationReport {
  status: "pass" | "warn" | "fail";
  issues: PodFileValidationIssue[];
}

export interface CreateOrderDraftOptions {
  /**
   * Called once per item before anything is sent to the provider. A
   * `fail` report on ANY item aborts the whole draft with a
   * `PodValidationError` and nothing reaches the vendor; `pass`/`warn`
   * proceed and the reports ride along in `PodOrderResult.validation`.
   * Omitted = no check (today's behaviour).
   */
  validate?: (
    item: PodOrderItem,
    index: number,
  ) => PodFileValidationReport | Promise<PodFileValidationReport>;
}

/** Provider-neutral order status. Adapters map their own enums into
 *  this; unknown provider states map to "unknown" (never throw on a
 *  status we haven't seen). */
export type PodOrderStatus =
  | "draft"
  | "pending"
  | "inprocess"
  | "fulfilled"
  | "canceled"
  | "failed"
  | "unknown";

export interface PodOrderResult {
  /** Provider's order ID (string — Printful's is numeric, others may
   *  not be). */
  providerOrderId: string;
  status: PodOrderStatus;
  /** Item + shipping + tax costs as reported by the provider, if
   *  available at this stage. Decimal strings in `currency`. */
  costs?: {
    currency: string;
    subtotal?: string;
    shipping?: string;
    tax?: string;
    total?: string;
  };
  /** Deep link to the order in the provider dashboard, when the
   *  adapter can construct one. */
  dashboardUrl?: string;
  /** Per-item pre-draft validation reports, present only when the
   *  caller passed `CreateOrderDraftOptions.validate`. */
  validation?: PodFileValidationReport[];
  /** The provider's raw response — for logging/debugging only; do not
   *  branch on it in app code. */
  raw?: unknown;
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export interface CatalogVariant {
  id: number;
  name: string;
  /** Provider's wholesale price as a decimal string. */
  price: string;
  currency: string;
  inStock?: boolean;
}

// ---------------------------------------------------------------------------
// Mockups
// ---------------------------------------------------------------------------

export interface GenerateMockupsInput {
  /** Catalog product ID (e.g. Printful 19 = 11oz mug). */
  productId: number;
  /** One or more catalog variant IDs to render. */
  variantIds: number[];
  /**
   * Publicly fetchable URL of the artwork to lay onto the product. A
   * watermarked PREVIEW image is fine here (and recommended) — the
   * mockup is shown to the shopper before purchase, so don't expose the
   * clean print file. PNG/JPG (providers may reject other formats).
   */
  imageUrl: string;
  /**
   * Provider placement key for where the art goes (Printful: "default"
   * for mugs/stickers/posters, "front" for apparel/totes,
   * "embroidery_front_large" for caps). Defaults to "default". Discover
   * valid keys via the provider's print-file/template metadata.
   */
  placement?: string;
  /** Output format. Defaults to "jpg". */
  format?: "jpg" | "png";
  /** Printify-only: which print provider produces the blueprint. */
  printProviderId?: number;
}

export interface MockupImage {
  variantId: number;
  placement: string;
  /**
   * Provider-hosted mockup image URL. **Temporary** — providers expire
   * these (Printful within ~weeks, others sooner). The consuming app
   * MUST download + re-store it (e.g. its own bucket) rather than
   * hotlink this URL in production.
   */
  url: string;
  /** Additional angles/views the provider rendered, if any. */
  extraUrls?: string[];
}

export interface GenerateMockupsResult {
  mockups: MockupImage[];
  /** Provider's raw task payload — logging/debugging only. */
  raw?: unknown;
}

// ---------------------------------------------------------------------------
// The provider contract
// ---------------------------------------------------------------------------

export interface PodProvider {
  readonly name: ProviderName;

  /**
   * Look up one catalog variant (verify an ID, read current wholesale
   * price/stock). Returns null when the variant doesn't exist —
   * callers use this for config validation, so "not found" is a
   * value, not an exception.
   *
   * Provider notes: Printful works keyless here; Printify requires
   * `PRINTIFY_API_KEY` AND `opts.printProviderId`.
   */
  getCatalogVariant(
    productId: number,
    variantId: number,
    opts?: { printProviderId?: number },
  ): Promise<CatalogVariant | null>;

  /**
   * Create an order as a DRAFT — never auto-confirms. Confirming
   * (= charging the provider account + starting fulfillment) is a
   * separate explicit call or a human action in the dashboard.
   */
  createOrderDraft(
    input: CreateOrderDraftInput,
    opts?: CreateOrderDraftOptions,
  ): Promise<PodOrderResult>;

  /** Read an order's current state. */
  getOrder(providerOrderId: string): Promise<PodOrderResult>;

  /**
   * Confirm a draft for fulfillment (charges the provider account).
   * Optional: adapters for providers without an API confirm step may
   * omit it — callers must feature-check before use.
   */
  confirmOrder?(providerOrderId: string): Promise<PodOrderResult>;

  /**
   * Render the given artwork onto the product → photorealistic mockup
   * image(s). Optional + provider-specific: Printful exposes a
   * dedicated async Mockup Generator; providers that generate mockups
   * only as a side effect of product creation (e.g. Printify) may omit
   * this — callers must feature-check before use. Returned URLs are
   * temporary; cache them.
   */
  generateMockups?(input: GenerateMockupsInput): Promise<GenerateMockupsResult>;
}
