/**
 * Public API for the `commonpod` package — provider-agnostic
 * print-on-demand integration. Sibling of `commonpayment` (payments)
 * and `commongenerator` (image generation) in the yabroexperiments
 * portfolio; same design stance: the package is storage-agnostic, the
 * consuming app owns the "which provider" decision and all persistence.
 *
 * Providers:
 *   - "printful" — international POD (FurryBooth English market).
 *   - "printify" — second vendor API.
 *   - "manual-email" — a Taiwan shop reached by email (no API). The
 *     adapter writes a job + job sheet; the APP sends the email.
 *   - "local-queue" — AC's own machines (NV2700 embroidery, laser, 3D
 *     printer). The adapter queues the job; a local puller drains it.
 *   - (planned) an Asia-region vendor API for a Traditional-Chinese
 *     FurryBooth at hahadoggo.com/booth — candidates from the 2026-05
 *     gogo-gallery POD research: 巨茂 / 理想 / Doabag. Adding one =
 *     new adapter file + ProviderName member; consuming apps switch
 *     via their own settings/env, zero product-code changes.
 *
 * Contract since 2026-12-20 (yabro-hq decision record
 * 2026-12-19-target-profile-package-for-physical-outputs §1.5):
 *   - items carry `files[]` with a ROLE each (print / preview / cutpath /
 *     stitch / separation / jobsheet); `printFileUrl` still works as
 *     the one `print` file.
 *   - `recipient` is optional — vendor adapters still require it,
 *     manual adapters do not (a job for your own machine has no address).
 *   - `createOrderDraft(input, { validate })` runs the app's file check
 *     (a commonspec `validate()` report) BEFORE anything is sent; a
 *     `fail` aborts with `PodValidationError`.
 *
 * Usage (consuming app):
 *
 * ```ts
 * import { createProvider, isProviderName } from "commonpod";
 *
 * const provider = createProvider("printful"); // app decides the name
 * const draft = await provider.createOrderDraft({
 *   externalId: order.id,
 *   recipient: { name, address1, city, countryCode: "US", zip },
 *   items: [{ variantId: 1320, quantity: 1, printFileUrl: signedUrl }],
 * });
 * // draft.providerOrderId, draft.status === "draft", draft.costs
 * ```
 *
 * Drafts never auto-confirm — confirming (which charges the provider
 * account and starts fulfillment) is an explicit `confirmOrder()` call
 * or a human action in the provider dashboard.
 */

export * from "./types";

export {
  PrintfulProvider,
  createPrintfulProvider,
  type PrintfulProviderConfig,
} from "./printful";

export {
  PrintifyProvider,
  createPrintifyProvider,
  type PrintifyProviderConfig,
} from "./printify";

export { itemFiles, printFileOf } from "./files";
export {
  PodValidationError,
  runPreDraftValidation,
  requireRecipient,
} from "./validation";
export {
  ManualProvider,
  createManualEmailProvider,
  createLocalQueueProvider,
  createMemoryJobSink,
  renderJobSheet,
  type ManualKind,
  type ManualJob,
  type ManualJobItem,
  type ManualOrderResult,
  type ManualProviderConfig,
  type JobSink,
  type JobSheetLang,
} from "./manual";

export {
  compositeLifestyleMockup,
  squareToQuad,
  invert3,
  applyHomography,
  isQuad,
  type Quad,
  type QuadPoint,
  type RawImage,
  type LifestyleCompositeOptions,
} from "./lifestyle-mockup";

import { createPrintfulProvider, type PrintfulProviderConfig } from "./printful";
import { createPrintifyProvider, type PrintifyProviderConfig } from "./printify";
import {
  createLocalQueueProvider,
  createManualEmailProvider,
  type ManualProviderConfig,
} from "./manual";
import type { PodProvider, ProviderName } from "./types";

const VALID_PROVIDERS: readonly ProviderName[] = [
  "printful",
  "printify",
  "manual-email",
  "local-queue",
];

/** Per-provider construction options. Vendor adapters read their
 *  credentials from env when no config is given; manual adapters
 *  REQUIRE a `sink` (there is no env var for "where do jobs go"). */
export type ProviderConfig =
  | PrintfulProviderConfig
  | PrintifyProviderConfig
  | ManualProviderConfig;

/** Type guard for provider names from settings rows / env / URLs. */
export function isProviderName(value: unknown): value is ProviderName {
  return (
    typeof value === "string" &&
    (VALID_PROVIDERS as readonly string[]).includes(value)
  );
}

/**
 * Instantiate the matching POD adapter by name. Throws on unknown
 * names — surface as a config error rather than silently defaulting.
 */
export function createProvider(
  name: ProviderName,
  config?: ProviderConfig,
): PodProvider {
  if (name === "printful") return createPrintfulProvider(config as PrintfulProviderConfig | undefined);
  if (name === "printify") return createPrintifyProvider(config as PrintifyProviderConfig | undefined);
  if (name === "manual-email") return createManualEmailProvider(config as ManualProviderConfig);
  if (name === "local-queue") return createLocalQueueProvider(config as ManualProviderConfig);
  throw new Error(
    `commonpod: unknown provider name "${name as string}". ` +
      `Valid: ${VALID_PROVIDERS.join(", ")}.`,
  );
}
