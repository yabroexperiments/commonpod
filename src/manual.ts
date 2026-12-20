/**
 * Manual-fulfilment adapters — the exits with NO vendor API behind them.
 *
 *   "manual-email"  a Taiwan print shop (網版 / 貼紙 / 熱轉印) reached by
 *                   email. The adapter writes a job (files + job sheet);
 *                   the consuming APP sends the email (draft-only stance:
 *                   this package never sends anything outward).
 *   "local-queue"   AC's own machines (Brother NV2700, laser, 3D printer).
 *                   The adapter writes the job to a queue; a small puller
 *                   on the desk machine drains it to a folder. The puller
 *                   is a separate tool, not part of this package.
 *
 * Both share one shape, `ManualJob`, and one storage seam, `JobSink`.
 * The package stays storage-agnostic: the consuming app injects a sink
 * (Supabase storage, a DB table, a folder) and this module never touches
 * I/O itself. `createMemoryJobSink()` is for tests.
 *
 * Status model: `draft` on creation → `confirmOrder()` = a human pressed
 * start → `pending`. Later states (`inprocess`, `fulfilled`, …) are set
 * by hand through `setStatus()` — there is no API to ask.
 *
 * Decision record: yabro-hq
 * docs/company/decisions/2026-12-19-target-profile-package-for-physical-outputs.md §1.5
 */
import { itemFiles } from "./files";
import { runPreDraftValidation } from "./validation";
import type {
  CatalogVariant,
  CreateOrderDraftInput,
  CreateOrderDraftOptions,
  PodFile,
  PodOrderResult,
  PodOrderStatus,
  PodProvider,
  PodRecipient,
  ProviderName,
} from "./types";

export type ManualKind = Extract<ProviderName, "manual-email" | "local-queue">;

export interface ManualJobItem {
  variantId: number;
  productId?: number;
  quantity: number;
  name?: string;
  retailPrice?: string;
  files: PodFile[];
}

/** The job as written to the sink. This IS the queue manifest the local
 *  puller reads, so keep it flat JSON with no class instances. */
export interface ManualJob {
  jobId: string;
  kind: ManualKind;
  /** The consuming app's own order id. */
  externalId: string;
  status: PodOrderStatus;
  createdAt: string;
  updatedAt: string;
  items: ManualJobItem[];
  recipient?: PodRecipient;
  note?: string;
  /** Human-readable work order, rendered by `renderJobSheet`. */
  jobSheet: string;
}

/** Storage seam. The consuming app implements it over its own store. */
export interface JobSink {
  put(job: ManualJob): Promise<void>;
  get(jobId: string): Promise<ManualJob | null>;
}

/** In-memory sink for tests and dry runs. */
export function createMemoryJobSink(): JobSink & { readonly jobs: Map<string, ManualJob> } {
  const jobs = new Map<string, ManualJob>();
  return {
    jobs,
    async put(job) {
      jobs.set(job.jobId, structuredClone(job));
    },
    async get(jobId) {
      const j = jobs.get(jobId);
      return j ? structuredClone(j) : null;
    },
  };
}

export type JobSheetLang = "zh-TW" | "en";

const L: Record<JobSheetLang, Record<string, string>> = {
  "zh-TW": {
    title: "工單",
    order: "訂單編號",
    created: "建立時間",
    status: "狀態",
    kind: "出口",
    items: "品項",
    files: "檔案",
    recipient: "收件人",
    noRecipient: "無（自取／自家機台）",
    note: "備註",
    "manual-email": "手動：店家（email）",
    "local-queue": "手動：本機佇列",
  },
  en: {
    title: "Job sheet",
    order: "Order id",
    created: "Created",
    status: "Status",
    kind: "Exit",
    items: "Items",
    files: "Files",
    recipient: "Recipient",
    noRecipient: "none (pickup / own machine)",
    note: "Note",
    "manual-email": "manual: shop by email",
    "local-queue": "manual: local machine queue",
  },
};

/**
 * Render the work order a human reads: one line per fact, one line per
 * file, blank line between blocks. Pure; the same input renders the
 * same text, so the sheet can be regenerated from the job at any time.
 */
export function renderJobSheet(
  job: Omit<ManualJob, "jobSheet">,
  lang: JobSheetLang = "zh-TW",
): string {
  const t = L[lang];
  const lines: string[] = [];
  lines.push(`${t.title} ${job.jobId}`);
  lines.push(`${t.order}：${job.externalId}`);
  lines.push(`${t.created}：${job.createdAt}`);
  lines.push(`${t.status}：${job.status}`);
  lines.push(`${t.kind}：${t[job.kind]}`);
  lines.push("");
  lines.push(`${t.items}：`);
  job.items.forEach((it, i) => {
    const label = it.name ?? `variant ${it.variantId}`;
    lines.push(`${i + 1}. ${label} × ${it.quantity}`);
    lines.push(`   ${t.files}：`);
    for (const f of it.files) {
      lines.push(`   - [${f.role}] ${f.filename ?? f.url}`);
    }
  });
  lines.push("");
  if (job.recipient) {
    const r = job.recipient;
    lines.push(`${t.recipient}：${r.name}`);
    lines.push(`${r.address1}${r.address2 ? " " + r.address2 : ""}`);
    lines.push(
      [r.city, r.stateCode, r.zip, r.countryCode].filter(Boolean).join(" "),
    );
    if (r.phone) lines.push(r.phone);
    if (r.email) lines.push(r.email);
  } else {
    lines.push(`${t.recipient}：${t.noRecipient}`);
  }
  if (job.note) {
    lines.push("");
    lines.push(`${t.note}：${job.note}`);
  }
  return lines.join("\n") + "\n";
}

export interface ManualProviderConfig {
  /** Where jobs are written and read. Required. */
  sink: JobSink;
  /** Job-sheet language. Default "zh-TW" (the shops and AC read it). */
  lang?: JobSheetLang;
  /** Override for deterministic tests. */
  idFactory?: () => string;
  /** Override for deterministic tests. */
  now?: () => Date;
}

/** `PodOrderResult` plus the job itself, so the app can send the email
 *  or show the sheet without a second read. */
export interface ManualOrderResult extends PodOrderResult {
  job: ManualJob;
}

export class ManualProvider implements PodProvider {
  readonly name: ManualKind;
  private readonly sink: JobSink;
  private readonly lang: JobSheetLang;
  private readonly idFactory: () => string;
  private readonly now: () => Date;

  constructor(kind: ManualKind, config: ManualProviderConfig) {
    if (!config?.sink) {
      throw new Error(
        `commonpod/${kind}: a JobSink is required (createProvider("${kind}", { sink })).`,
      );
    }
    this.name = kind;
    this.sink = config.sink;
    this.lang = config.lang ?? "zh-TW";
    this.idFactory = config.idFactory ?? (() => globalThis.crypto.randomUUID());
    this.now = config.now ?? (() => new Date());
  }

  /** Manual exits have no catalog; the app owns product definitions. */
  async getCatalogVariant(): Promise<CatalogVariant | null> {
    return null;
  }

  private toResult(job: ManualJob): ManualOrderResult {
    return {
      providerOrderId: job.jobId,
      status: job.status,
      job,
      raw: job,
    };
  }

  async createOrderDraft(
    input: CreateOrderDraftInput,
    opts?: CreateOrderDraftOptions,
  ): Promise<ManualOrderResult> {
    const validation = await runPreDraftValidation(input, opts, this.name);
    const createdAt = this.now().toISOString();
    const base: Omit<ManualJob, "jobSheet"> = {
      jobId: this.idFactory(),
      kind: this.name,
      externalId: input.externalId,
      status: "draft",
      createdAt,
      updatedAt: createdAt,
      items: input.items.map((it) => ({
        variantId: it.variantId,
        productId: it.productId,
        quantity: it.quantity,
        name: it.name,
        retailPrice: it.retailPrice,
        files: itemFiles(it),
      })),
      recipient: input.recipient,
      note: input.note,
    };
    const job: ManualJob = { ...base, jobSheet: renderJobSheet(base, this.lang) };
    await this.sink.put(job);
    const result = this.toResult(job);
    if (validation) result.validation = validation;
    return result;
  }

  async getOrder(providerOrderId: string): Promise<ManualOrderResult> {
    const job = await this.sink.get(providerOrderId);
    if (!job) {
      throw new Error(`commonpod/${this.name}: job ${providerOrderId} not found in sink.`);
    }
    return this.toResult(job);
  }

  /** A human pressed start (email sent / file copied to the machine).
   *  Moves `draft` → `pending`. Charges nothing — there is nothing to
   *  charge. */
  async confirmOrder(providerOrderId: string): Promise<ManualOrderResult> {
    return this.setStatus(providerOrderId, "pending");
  }

  /** Manual exits have no API to ask, so later states are set by hand
   *  (`inprocess` when stitching starts, `fulfilled` when handed over). */
  async setStatus(providerOrderId: string, status: PodOrderStatus): Promise<ManualOrderResult> {
    const job = await this.sink.get(providerOrderId);
    if (!job) {
      throw new Error(`commonpod/${this.name}: job ${providerOrderId} not found in sink.`);
    }
    const updated: ManualJob = {
      ...job,
      status,
      updatedAt: this.now().toISOString(),
    };
    updated.jobSheet = renderJobSheet(updated, this.lang);
    await this.sink.put(updated);
    return this.toResult(updated);
  }
}

export function createManualEmailProvider(config: ManualProviderConfig): ManualProvider {
  return new ManualProvider("manual-email", config);
}

export function createLocalQueueProvider(config: ManualProviderConfig): ManualProvider {
  return new ManualProvider("local-queue", config);
}
