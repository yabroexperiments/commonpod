/**
 * File-role helpers shared by every adapter.
 *
 * The contract moved from one `printFileUrl` per item to `files[]` with
 * a role each (2026-12-20). These helpers are the ONLY place the two
 * spellings meet, so an adapter never has to know which one the
 * consumer used.
 */
import type { PodFile, PodOrderItem, ProviderName } from "./types";

/**
 * The item's files in the new shape. `files` wins when present;
 * otherwise the deprecated `printFileUrl` becomes one `print` file.
 * Throws when the item has neither — an order without a file is a
 * config error, never something to send to a vendor.
 */
export function itemFiles(item: PodOrderItem): PodFile[] {
  if (item.files && item.files.length > 0) return item.files;
  if (item.printFileUrl) return [{ url: item.printFileUrl, role: "print" }];
  throw new Error(
    "commonpod: order item has neither files[] nor printFileUrl.",
  );
}

/**
 * The single `print` file a vendor adapter sends. Vendor APIs (Printful,
 * Printify) take exactly one artwork per placement, so an item with
 * zero or several `print` files is rejected here, before any request.
 */
export function printFileOf(item: PodOrderItem, provider: ProviderName): string {
  const prints = itemFiles(item).filter((f) => f.role === "print");
  if (prints.length !== 1) {
    throw new Error(
      `commonpod/${provider}: each item needs exactly one file with role "print" (got ${prints.length}).`,
    );
  }
  return prints[0]!.url;
}
