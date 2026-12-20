/**
 * Pre-draft validation + recipient gate, shared by every adapter.
 *
 * Why: until 2026-12-20 `printFileUrl` was taken on faith — a 1024 px
 * square could go to an 11 oz mug wrap and nothing warned. The check
 * itself lives in the consuming app (it runs the commonspec profile and
 * returns the report); this module only enforces the verdict and makes
 * sure a failed item never reaches a vendor.
 */
import type {
  CreateOrderDraftInput,
  CreateOrderDraftOptions,
  PodFileValidationReport,
  PodRecipient,
  ProviderName,
} from "./types";

/** Thrown by `createOrderDraft` when any item's report is `fail`. The
 *  draft was NOT created; `reports` holds every item's report so the
 *  caller can show all codes at once. */
export class PodValidationError extends Error {
  readonly provider: ProviderName;
  readonly reports: PodFileValidationReport[];
  constructor(provider: ProviderName, reports: PodFileValidationReport[]) {
    const failing = reports
      .map((r, i) => ({ r, i }))
      .filter((x) => x.r.status === "fail");
    const codes = failing
      .flatMap((x) =>
        x.r.issues
          .filter((is) => is.severity === "fail")
          .map((is) => `item ${x.i}: ${is.code}`),
      )
      .join(", ");
    super(
      `commonpod/${provider}: pre-draft validation failed on ${failing.length} item(s)` +
        (codes ? ` — ${codes}` : "") +
        ". Nothing was sent to the provider.",
    );
    this.name = "PodValidationError";
    this.provider = provider;
    this.reports = reports;
  }
}

/**
 * Run the caller's validate hook over every item, in order. Returns the
 * reports (to attach to the result) or `undefined` when no hook was
 * given. Throws `PodValidationError` on any `fail`.
 */
export async function runPreDraftValidation(
  input: CreateOrderDraftInput,
  opts: CreateOrderDraftOptions | undefined,
  provider: ProviderName,
): Promise<PodFileValidationReport[] | undefined> {
  const validate = opts?.validate;
  if (!validate) return undefined;
  const reports: PodFileValidationReport[] = [];
  for (let i = 0; i < input.items.length; i++) {
    reports.push(await validate(input.items[i]!, i));
  }
  if (reports.some((r) => r.status === "fail")) {
    throw new PodValidationError(provider, reports);
  }
  return reports;
}

/** Vendor adapters ship to an address: no recipient is a config error,
 *  surfaced before any request. */
export function requireRecipient(
  input: CreateOrderDraftInput,
  provider: ProviderName,
): PodRecipient {
  if (!input.recipient) {
    throw new Error(
      `commonpod/${provider}: recipient is required (this provider ships to an address). ` +
        `Only manual adapters (manual-email, local-queue) accept an order without one.`,
    );
  }
  return input.recipient;
}
