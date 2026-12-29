import { LeadSlots, emptySlots } from "./types";
import { budgetBandFor, extractSlots } from "./qualifier";

export interface SlotExtractor {
  readonly name: string;
  extract(slots: LeadSlots, utterance: string): Promise<LeadSlots>;
}

export class RuleExtractor implements SlotExtractor {
  readonly name = "rules";
  async extract(slots: LeadSlots, utterance: string): Promise<LeadSlots> {
    return extractSlots(slots, utterance);
  }
}

const PROPERTY_USE = new Set(["home", "business"]);
const OWNERSHIP = new Set(["owned", "rented"]);
const TIMELINE = new Set(["this-week", "this-month", "1-3-months", "researching"]);
const clean = (v: unknown, max = 80) => typeof v === "string" ? v.replace(/[<>]/g, "").trim().slice(0, max) || undefined : undefined;
const num = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? Math.round(v) : undefined;

/** Whitelist LLM JSON into LeadSlots. Anything odd is dropped, never trusted. */
export function sanitizeLlmSlots(raw: unknown): Partial<LeadSlots> {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const out: Partial<LeadSlots> = {};
  if (PROPERTY_USE.has(String(r.propertyUse))) out.propertyUse = r.propertyUse as LeadSlots["propertyUse"];
  if (OWNERSHIP.has(String(r.ownership))) out.ownership = r.ownership as LeadSlots["ownership"];
  if (TIMELINE.has(String(r.timeline))) out.timeline = r.timeline as LeadSlots["timeline"];
  out.propertyType = clean(r.propertyType, 40);
  out.budgetNote = clean(r.budgetNote, 120);
  out.timelineNote = clean(r.timelineNote, 120);
  out.area = clean(r.area, 60);
  out.name = clean(r.name, 60);
  out.visitSlot = clean(r.visitSlot, 40);
  if (typeof r.landlordPermission === "boolean") out.landlordPermission = r.landlordPermission;
  const budget = num(r.budgetNgn, 100000, 100000000);
  if (budget) { out.budgetNgn = budget; out.budgetBand = budgetBandFor(budget); }
  const phone = clean(r.callbackNumber, 20)?.replace(/[\s-]/g, "");
  if (phone && /^(?:\+234|0)[789][01]\d{8}$/.test(phone)) out.callbackNumber = phone;
  const load = (r.load && typeof r.load === "object") ? r.load as Record<string, unknown> : {};
  const items = Array.isArray(load.items) ? load.items.map((x) => clean(x, 40)).filter(Boolean).slice(0, 12) as string[] : [];
  out.load = { items, airConditioners: num(load.airConditioners, 0, 50), monthlyEnergySpendNgn: num(load.monthlyEnergySpendNgn, 1000, 2000000) };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as Partial<LeadSlots>;
}

export function mergeSlots(target: LeadSlots, patch: Partial<LeadSlots>): LeadSlots {
  const { load, ...rest } = patch;
  Object.assign(target, rest);
  if (load) {
    for (const item of load.items) if (!target.load.items.includes(item)) target.load.items.push(item);
    if (load.airConditioners !== undefined) target.load.airConditioners = load.airConditioners;
    if (load.monthlyEnergySpendNgn !== undefined) target.load.monthlyEnergySpendNgn = load.monthlyEnergySpendNgn;
  }
  return target;
}

export interface LlmConfig { apiKey?: string; endpoint?: string; model?: string; timeoutMs?: number; fetchFn?: typeof fetch; }

/**
 * Optional OpenAI-compatible JSON extractor. Rules always run first, LLM only
 * fills gaps, and any timeout, HTTP error or bad JSON falls back to rules.
 * No key configured means pure rules, so local tests spend nothing.
 */
export class LlmExtractor implements SlotExtractor {
  readonly name = "llm+rules-fallback";
  constructor(private cfg: LlmConfig) {}
  async extract(slots: LeadSlots, utterance: string): Promise<LeadSlots> {
    extractSlots(slots, utterance);
    if (!this.cfg.apiKey || !this.cfg.endpoint || !this.cfg.model) return slots;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.cfg.timeoutMs ?? 2500);
      const res = await (this.cfg.fetchFn ?? fetch)(this.cfg.endpoint, {
        method: "POST", signal: ctrl.signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.cfg.apiKey}` },
        body: JSON.stringify({ model: this.cfg.model, temperature: 0, response_format: { type: "json_object" },
          messages: [
            { role: "system", content: "Extract solar lead slots as JSON only. Keys: propertyUse home|business, propertyType, ownership owned|rented, landlordPermission boolean, area, load {items string[], airConditioners number, monthlyEnergySpendNgn number}, budgetNgn number, timeline this-week|this-month|1-3-months|researching, name, callbackNumber, visitSlot. Omit unknown. Never invent a price or quote." },
            { role: "user", content: utterance.slice(0, 1000) },
          ] }),
      });
      clearTimeout(timer);
      if (!res.ok) return slots;
      const data: any = await res.json();
      const text = data?.choices?.[0]?.message?.content;
      if (typeof text !== "string") return slots;
      return mergeSlots(slots, sanitizeLlmSlots(JSON.parse(text)));
    } catch { return slots; }
  }
}

export function createExtractor(env: NodeJS.ProcessEnv = process.env): SlotExtractor {
  if (env.LLM_API_KEY && env.LLM_ENDPOINT && env.LLM_MODEL) {
    return new LlmExtractor({ apiKey: env.LLM_API_KEY, endpoint: env.LLM_ENDPOINT, model: env.LLM_MODEL });
  }
  return new RuleExtractor();
}
export { emptySlots };
