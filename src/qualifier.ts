import {
  BudgetBand,
  LeadScore,
  LeadSlots,
  SERVICE_AREAS,
  Timeline,
  TurnResult,
  emptySlots,
} from "./types";

/**
 * Rule-based qualification state machine (hello-world brain).
 *
 * Design rule from the Revore system: qualify budget, property, load and
 * timeline BEFORE any quote, then book a site visit confirmed twice.
 * An LLM extractor can replace `extractSlots` later behind the same
 * LeadSlots shape; the flow, scoring and guardrails stay identical.
 */

const APPLIANCES: Array<[RegExp, string]> = [
  [/\b(fridge|refrigerator)\b/, "fridge"],
  [/\bfreezer\b/, "freezer"],
  [/\b(air conditioner|air conditioners|a\.?c\.?|ac)\b/, "air conditioner"],
  [/\b(pumping machine|water pump|pump)\b/, "pumping machine"],
  [/\b(washing machine)\b/, "washing machine"],
  [/\b(tv|television)\b/, "tv"],
  [/\b(lights?|bulbs?)\b/, "lights"],
  [/\b(fans?)\b/, "fan"],
  [/\b(computers?|laptops?)\b/, "computer"],
  [/\b(inverter|battery|batteries)\b/, "existing inverter/battery"],
];

const WORD_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

/** Parse a naira amount like "2.5 million", "800k", "₦1,500,000", "three million". */
export function parseNaira(text: string): number | undefined {
  const t = text.toLowerCase().replace(/,/g, "");
  const million = t.match(/(\d+(?:\.\d+)?)\s*(?:million|m\b)/);
  if (million) return Math.round(parseFloat(million[1]) * 1_000_000);
  const wordMillion = t.match(
    /\b(one|two|three|four|five|six|seven|eight|nine|ten)(?:\s+point\s+(five))?\s+million\b/,
  );
  if (wordMillion) {
    const base = WORD_NUMBERS[wordMillion[1]] + (wordMillion[2] ? 0.5 : 0);
    return Math.round(base * 1_000_000);
  }
  const thousand = t.match(/(\d+(?:\.\d+)?)\s*(?:k\b|thousand)/);
  if (thousand) return Math.round(parseFloat(thousand[1]) * 1_000);
  const plain = t.match(/(?:₦|ngn|naira)?\s*(\d{5,})/);
  if (plain) return parseInt(plain[1], 10);
  return undefined;
}

export function budgetBandFor(amount: number): BudgetBand {
  if (amount < 1_000_000) return "under-1m";
  if (amount < 2_000_000) return "1m-2m";
  if (amount < 4_000_000) return "2m-4m";
  return "4m-plus";
}

function parseTimeline(t: string): Timeline | undefined {
  if (/\b(this week|immediately|urgent|as soon as possible|asap|now now)\b/.test(t)) return "this-week";
  if (/\b(this month|next week|within (a|one) month|before month end)\b/.test(t)) return "this-month";
  if (/\b(next month|two months|2 months|three months|3 months|few months|1-3 months)\b/.test(t)) return "1-3-months";
  if (/\b(just (asking|checking|researching)|researching|not sure|later|no rush)\b/.test(t)) return "researching";
  return undefined;
}

/** Fill any slots mentioned in one caller utterance. Mutates and returns slots. */
export function extractSlots(slots: LeadSlots, utterance: string): LeadSlots {
  const t = ` ${utterance.toLowerCase()} `;

  if (/\b(home|house|flat|apartment|duplex|bungalow)\b/.test(t)) slots.propertyUse = "home";
  if (/\b(shop|office|business|store|salon|restaurant|hotel|school|clinic)\b/.test(t)) {
    slots.propertyUse = "business";
  }
  const typeMatch = t.match(/\b(duplex|bungalow|flat|apartment|shop|office|store|salon|restaurant)\b/);
  if (typeMatch) slots.propertyType = typeMatch[1];

  if (/\b(i own|we own|my own|owned|owner|landlord is me)\b/.test(t)) slots.ownership = "owned";
  if (/\b(rent|rented|renting|tenant)\b/.test(t)) slots.ownership = "rented";
  if (/\b(landlord (has )?(agreed|approved|said yes)|permission from (my )?landlord)\b/.test(t)) {
    slots.landlordPermission = true;
  }
  if (/\b(landlord (has not|hasn't|did not|didn't) (agreed|approved)|no permission)\b/.test(t)) {
    slots.landlordPermission = false;
  }

  for (const area of SERVICE_AREAS) {
    if (t.includes(` ${area}`) || t.includes(`in ${area}`)) {
      slots.area = area.replace(/\b\w/g, (c) => c.toUpperCase());
      break;
    }
  }
  if (!slots.area) {
    const areaMatch = t.match(/\b(?:in|at|around)\s+([a-z][a-z ]{2,20}?)(?:\.|,| and | but |$)/);
    if (areaMatch && !/^(home|the|my|a|an)\b/.test(areaMatch[1].trim())) {
      slots.area = areaMatch[1].trim().replace(/\b\w/g, (c) => c.toUpperCase());
    }
  }

  for (const [pattern, label] of APPLIANCES) {
    if (pattern.test(t) && !slots.load.items.includes(label)) slots.load.items.push(label);
  }
  const acCount = t.match(/\b(\d+|one|two|three|four|five)\s+(?:air conditioners?|a\.?c\.?s?|acs)\b/);
  if (acCount) {
    slots.load.airConditioners = WORD_NUMBERS[acCount[1]] ?? parseInt(acCount[1], 10);
  }
  if (/\b(spend|spending|fuel|generator|gen|petrol|diesel|nepa|electricity bill)\b/.test(t)) {
    const spend = parseNaira(utterance);
    if (spend && spend < 2_000_000) slots.load.monthlyEnergySpendNgn = spend;
  }

  // Budget only counts when the caller talks money as budget, or no spend
  // context claimed the amount first.
  const spendContext = /\b(spend|spending|fuel|generator|gen|petrol|diesel|nepa|electricity bill)\b/.test(t);
  if (/\b(budget|afford|set aside)\b/.test(t) || !spendContext) {
    // Strip phone numbers first so 08031234567 is never read as a budget.
    const withoutPhone = utterance.replace(/(?:\+?234|0)[789][01][\d\s-]{8,}/g, " ");
    const amount = parseNaira(withoutPhone);
    if (amount && amount >= 100_000 && amount <= 100_000_000) {
      slots.budgetNgn = amount;
      slots.budgetBand = budgetBandFor(amount);
    }
  }

  const timeline = parseTimeline(t);
  if (timeline) slots.timeline = timeline;

  const nameMatch = utterance.match(/\b(?:[Mm]y name is|[Ii] am|[Ii]'m|[Tt]his is)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/);
  if (nameMatch && !/^(looking|calling|interested|in|at|from)$/i.test(nameMatch[1])) {
    slots.name = nameMatch[1];
  }
  const phone = utterance.replace(/[\s-]/g, "").match(/(?:\+?234|0)[789][01]\d{8}/);
  if (phone) slots.callbackNumber = phone[0];

  if (/\b(tomorrow).*(morning|10|ten)\b/.test(t) || /\b10\s*(am|in the morning)\b/.test(t)) {
    slots.visitSlot = "tomorrow 10:00am";
  }
  if (/\b(tomorrow).*(afternoon|2|two)\b/.test(t) || /\b2\s*(pm|in the afternoon)\b/.test(t)) {
    slots.visitSlot = "tomorrow 2:00pm";
  }

  return slots;
}

export function scoreLead(slots: LeadSlots): LeadScore {
  let score = 0;
  const reasons: string[] = [];
  const flags: string[] = [];

  if (slots.budgetBand === "4m-plus") { score += 30; reasons.push("budget 4m+"); }
  else if (slots.budgetBand === "2m-4m") { score += 26; reasons.push("budget 2m-4m"); }
  else if (slots.budgetBand === "1m-2m") { score += 18; reasons.push("budget 1m-2m"); }
  else if (slots.budgetBand === "under-1m") { score += 6; flags.push("budget under 1m, likely undersized system"); }

  if (slots.timeline === "this-week") { score += 25; reasons.push("wants install this week"); }
  else if (slots.timeline === "this-month") { score += 20; reasons.push("install this month"); }
  else if (slots.timeline === "1-3-months") { score += 10; reasons.push("install in 1-3 months"); }
  else if (slots.timeline === "researching") { score += 2; flags.push("just researching"); }

  if (slots.ownership === "owned") { score += 15; reasons.push("owns property"); }
  else if (slots.ownership === "rented" && slots.landlordPermission) { score += 10; reasons.push("renter with landlord permission"); }
  else if (slots.ownership === "rented") { score += 2; flags.push("renter, landlord permission unknown"); }

  if (slots.load.items.length >= 3) { score += 15; reasons.push(`clear load: ${slots.load.items.join(", ")}`); }
  else if (slots.load.items.length >= 1) { score += 8; reasons.push(`some load named: ${slots.load.items.join(", ")}`); }
  if (slots.load.monthlyEnergySpendNgn) reasons.push(`spends about ₦${slots.load.monthlyEnergySpendNgn.toLocaleString("en-NG")}/month on energy`);

  if (slots.area && SERVICE_AREAS.includes(slots.area.toLowerCase())) {
    score += 15; reasons.push(`in service area (${slots.area})`);
  } else if (slots.area) {
    flags.push(`outside listed service areas (${slots.area})`);
  }

  const band = score >= 70 ? "hot" : score >= 45 ? "warm" : "cold";
  return { score, band, reasons, flags };
}

const ASKS_PRICE = /\b(how much|price|cost|quote|quotation|charge)\b/;

export class Qualifier {
  slots: LeadSlots = emptySlots();
  private confirmStage: "none" | "awaiting-confirm" | "done" = "none";
  bookingId?: string;

  constructor(
    private installerName = "SunPeak Solar",
    private agentName = "Ada",
  ) {}

  greeting(): string {
    return (
      `Hello, thank you for calling ${this.installerName}. This is ${this.agentName}, ` +
      `an AI assistant. This call may be recorded for quality. ` +
      `Are you looking to power your home or your business?`
    );
  }

  /** Handle one caller utterance, return what to say next. */
  handle(utterance: string): TurnResult {
    const text = utterance.trim();
    extractSlots(this.slots, text);
    const lower = text.toLowerCase();

    if (this.confirmStage === "awaiting-confirm") {
      if (/\b(yes|correct|confirm|that is right|that's right|ok|okay)\b/.test(lower)) {
        this.slots.visitConfirmed = true;
        this.confirmStage = "done";
        this.bookingId = `RV-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
        return this.result(
          `Perfect, your site visit is booked for ${this.slots.visitSlot}. ` +
          `Booking reference ${this.bookingId}. Our engineer will call to confirm again before coming. ` +
          `Thank you for calling ${this.installerName}.`,
          true,
        );
      }
      if (/\b(no|wrong|change)\b/.test(lower)) {
        this.confirmStage = "none";
        this.slots.visitSlot = undefined;
        return this.result("No problem. Would tomorrow morning at 10, or tomorrow afternoon at 2, work better?", false);
      }
    }

    if (ASKS_PRICE.test(lower) && !this.slots.budgetBand) {
      return this.result(
        "I cannot give an exact price on this call, because the right system depends on your load and your roof. " +
        "That is what the free site visit is for. So I can guide you well, what budget range are you working with?",
        false,
      );
    }

    const next = this.nextQuestion();
    if (next) return this.result(next, false);

    // All qualification slots filled: offer / confirm the visit (twice).
    if (!this.slots.visitSlot) {
      return this.result(
        "Thank you. Based on what you have told me, the next step is a free site visit so we can size the system properly. " +
        "Would tomorrow morning at 10, or tomorrow afternoon at 2, work for you?",
        false,
      );
    }
    this.confirmStage = "awaiting-confirm";
    return this.result(
      `Let me confirm: site visit ${this.slots.visitSlot} at your ${this.slots.propertyType ?? this.slots.propertyUse ?? "property"}` +
      `${this.slots.area ? ` in ${this.slots.area}` : ""}` +
      `${this.slots.name ? `, for ${this.slots.name}` : ""}. Is that correct?`,
      false,
    );
  }

  private nextQuestion(): string | undefined {
    const s = this.slots;
    if (!s.propertyUse) return "Are you looking to power your home or your business?";
    if (!s.area) return "Which area is the property in?";
    if (!s.ownership) return "Do you own the property, or are you renting?";
    if (s.ownership === "rented" && s.landlordPermission === undefined) {
      return "Has your landlord agreed to a solar installation on the roof?";
    }
    if (s.load.items.length === 0) {
      return "What do you most need to power? For example fridge, air conditioners, pumping machine, lights.";
    }
    if (!s.budgetBand) {
      return "What budget range are you working with for the full system, so we size it to what fits?";
    }
    if (!s.timeline) return "How soon are you hoping to have it installed?";
    if (!s.name) return "May I have your name for the visit booking?";
    return undefined;
  }

  private result(reply: string, done: boolean): TurnResult {
    return { reply, done, slots: this.slots, score: scoreLead(this.slots) };
  }

  /** Installer-facing summary, printed at call end / served at /leads. */
  summary(): string {
    const s = this.slots;
    const score = scoreLead(s);
    const lines = [
      `Lead score: ${score.score}/100 (${score.band})`,
      `Name: ${s.name ?? "unknown"}  Callback: ${s.callbackNumber ?? "unknown"}`,
      `Property: ${s.propertyUse ?? "?"} ${s.propertyType ?? ""} in ${s.area ?? "?"}, ${s.ownership ?? "ownership unknown"}`.trim(),
      `Load: ${s.load.items.join(", ") || "not stated"}` +
        (s.load.airConditioners ? ` (${s.load.airConditioners} AC)` : "") +
        (s.load.monthlyEnergySpendNgn ? `, spends ~₦${s.load.monthlyEnergySpendNgn.toLocaleString("en-NG")}/month` : ""),
      `Budget: ${s.budgetNgn ? `₦${s.budgetNgn.toLocaleString("en-NG")}` : "?"} (${s.budgetBand ?? "unknown band"})`,
      `Timeline: ${s.timeline ?? "unknown"}`,
      `Visit: ${s.visitSlot ?? "not booked"}${s.visitConfirmed ? `, confirmed, ref ${this.bookingId}` : ""}`,
      `Why: ${score.reasons.join("; ") || "little signal yet"}`,
    ];
    if (score.flags.length) lines.push(`Flags: ${score.flags.join("; ")}`);
    lines.push(`Next action: ${score.band === "hot" ? "call within 5 minutes" : score.band === "warm" ? "call same day" : "nurture, send guide"}`);
    return lines.join("\n");
  }
}
