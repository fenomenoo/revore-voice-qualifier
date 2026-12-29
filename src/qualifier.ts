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

/** Rough conversion so a dollar budget still lands in a naira band. */
export const USD_NGN_APPROX = 1500;

const UNIT_MULTIPLIER: Record<string, number> = {
  k: 1_000, thousand: 1_000, m: 1_000_000, million: 1_000_000,
};
const NUMBER_TOKEN = String.raw`(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)`;
const UNIT_TOKEN = String.raw`(?:million|thousand|m|k)`;

function tokenValue(token: string): number {
  return WORD_NUMBERS[token] ?? parseFloat(token);
}

export interface ParsedBudget {
  /** Naira amount used for banding. For a range this is the midpoint. */
  amountNgn: number;
  /** What the caller actually said, kept for the installer. */
  note: string;
}

/**
 * Parse a budget amount or range, in naira or dollars.
 * Handles "500k to 1m naira", "500k-1m", "1 to 2 million", "between one and
 * two million", "$500-1000", "500 to 1000 dollars", "3.5 million", "800k",
 * "₦1,500,000", "five hundred thousand", "half a million".
 * A range is banded on its midpoint and the original range is kept as a note,
 * so "500k to 1m" is under-1m, not silently rounded up to 1m-2m.
 */
export function parseBudget(text: string): ParsedBudget | undefined {
  const t = text.toLowerCase().replace(/,/g, "").replace(/[–—]/g, "-");
  const isDollars = /\$|\b(dollars?|usd)\b/.test(t);
  const fx = isDollars ? USD_NGN_APPROX : 1;
  const fmt = (n: number) => n.toLocaleString("en-NG");

  // Range first: "500k to 1m", "$500-1000", "1 to 2 million", "one to two million".
  const range = t.match(new RegExp(
    String.raw`(?:\$|₦|ngn\s*)?\s*(${NUMBER_TOKEN})\s*(${UNIT_TOKEN})?\b\s*(?:-|to|and)\s*(?:\$|₦|ngn\s*)?\s*(${NUMBER_TOKEN})\s*(${UNIT_TOKEN})?\b`,
  ));
  if (range) {
    const [, rawA, unitA, rawB, unitB] = range;
    const a = tokenValue(rawA);
    const b = tokenValue(rawB);
    let multA = unitA ? UNIT_MULTIPLIER[unitA] : undefined;
    let multB = unitB ? UNIT_MULTIPLIER[unitB] : undefined;
    // Inherit a missing unit only when it stays plausible: "1 to 2 million"
    // and "50 to 100k" inherit, "500 to 1m" does not become 500 million.
    if (multA === undefined && multB !== undefined && a * multB <= Math.max(b * multB, 1) * 20) multA = multB;
    if (multB === undefined && multA !== undefined && b * multA <= Math.max(a * multA, 1) * 20) multB = multA;
    const amountA = a * (multA ?? 1) * fx;
    const amountB = b * (multB ?? 1) * fx;
    const hasMoneySignal = Boolean(unitA || unitB || isDollars || /₦|\b(ngn|naira|budget|afford)\b/.test(t));
    // Bare small ranges ("1-3 months", "2 to 3 air conditioners") are not money.
    if (hasMoneySignal && amountA >= 10_000 && amountB >= 10_000) {
      const low = Math.min(amountA, amountB);
      const high = Math.max(amountA, amountB);
      const midpoint = Math.round((low + high) / 2);
      const said = range[0].trim();
      return {
        amountNgn: midpoint,
        note: isDollars
          ? `range ${said} dollars, about NGN ${fmt(low)} to NGN ${fmt(high)}`
          : `range NGN ${fmt(low)} to NGN ${fmt(high)}`,
      };
    }
  }

  const single = parseSingleAmount(t);
  if (single === undefined) return undefined;
  const amountNgn = Math.round(single * fx);
  return {
    amountNgn,
    note: isDollars ? `about ${fmt(single)} dollars, about NGN ${fmt(amountNgn)}` : `NGN ${fmt(amountNgn)}`,
  };
}

function parseSingleAmount(t: string): number | undefined {
  if (/\bhalf\s+(?:a\s+)?million\b/.test(t)) return 500_000;
  const hundredThousand = t.match(
    /\b(one|two|three|four|five|six|seven|eight|nine)\s+hundred\s+thousand\b/,
  );
  if (hundredThousand) return WORD_NUMBERS[hundredThousand[1]] * 100_000;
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
  const wordThousand = t.match(
    /\b(one|two|three|four|five|six|seven|eight|nine|ten)\s+thousand\b/,
  );
  if (wordThousand) return WORD_NUMBERS[wordThousand[1]] * 1_000;
  // Plain large number, or a plain number with an explicit currency marker
  // ("$1000", "1000 dollars", "₦500000"). Bare small numbers stay ambiguous.
  const plain = t.match(/(?:\$|₦|ngn|naira|dollars?|usd)\s*(\d+(?:\.\d+)?)/)
    ?? t.match(/(\d+(?:\.\d+)?)\s*(?:dollars?|usd|naira|ngn)\b/)
    ?? t.match(/\b(\d{5,})\b/);
  if (plain) return parseFloat(plain[1]);
  return undefined;
}

/** Parse a naira amount like "2.5 million", "800k", "₦1,500,000", "three million", or a range. */
export function parseNaira(text: string): number | undefined {
  return parseBudget(text)?.amountNgn;
}

export function budgetBandFor(amount: number): BudgetBand {
  if (amount < 1_000_000) return "under-1m";
  if (amount < 2_000_000) return "1m-2m";
  if (amount < 4_000_000) return "2m-4m";
  return "4m-plus";
}

/**
 * Timeline from how callers actually answer "how soon?": "soon", "asap",
 * "next week", "whenever", a bare "when", "in two weeks", "not sure".
 * Explicit timeframes beat vague words, and any vague answer still counts,
 * so the agent never has to ask the same question twice to fill this slot.
 */
export function parseTimeline(text: string): Timeline | undefined {
  const t = ` ${text.toLowerCase().replace(/[–—]/g, "-")} `;
  if (/\b(just (asking|checking|researching|looking)|only (asking|checking|researching)|no rush|not in a hurry)\b/.test(t)) {
    return "researching";
  }
  // Numeric horizons: "in 10 days", "2 weeks", "in three months".
  const horizon = t.match(
    /\b(in|within|after)?\s*(\d+|one|two|three|four|five|six|eight|ten|twelve)\s*(days?|weeks?|months?)\b/,
  );
  const shortAnswer = text.trim().split(/\s+/).length <= 5;
  if (horizon && (horizon[1] || shortAnswer || /\b(install|installed|timeline|soon)\b/.test(t))) {
    const n = tokenValue(horizon[2]);
    const unit = horizon[3];
    const days = unit.startsWith("day") ? n : unit.startsWith("week") ? n * 7 : n * 30;
    if (days <= 7) return "this-week";
    if (days <= 31) return "this-month";
    return "1-3-months";
  }
  // "Tomorrow morning at 10" is a visit time, not an install timeline, so
  // today/tomorrow only count as a timeline when said on their own or with
  // install/start. Otherwise a visit answer would overwrite the timeline.
  if (/\b(today|tomorrow)\b/.test(t)
    && (text.trim().split(/\s+/).length <= 4 || /\b(install|installed|start|begin)\b/.test(t))) {
    return "this-week";
  }
  if (/\b(this week|this weekend|immediately|right away|now now|urgent|urgently|as soon as possible|asap|a\.?s\.?a\.?p\.?|very soon|soonest|within a week|in a few days|few days|before the weekend)\b/.test(t)) {
    return "this-week";
  }
  if (/\b(next month|few months|couple of months|next quarter|early next year|next year|in january|in february|in march|in april|in may|in june|in july|in august|in september|in october|in november|in december|1-3 months|one to three months)\b/.test(t)) {
    return "1-3-months";
  }
  if (/\b(next week|this month|within (a|one) month|in (a|one) month|before month end|end of (the )?month|month end|couple of weeks|few weeks|next few weeks)\b/.test(t)) {
    return "this-month";
  }
  // Vague but real answers. "Soon" is a this-month intent, not a non-answer.
  if (/\b(soon|soonish|shortly|in a bit|before long)\b/.test(t)) return "this-month";
  if (/\b(whenever|when (i am|i'm|we are|we're) ready|when ready|when possible|when i can|when we can|any ?time|sometime|eventually|later|not sure|undecided|researching|in a while|still thinking|still planning|just planning)\b/.test(t)) {
    return "researching";
  }
  // A bare "when" / "when?" is all some callers give. Accept it as vague
  // rather than repeating the question at them.
  if (/^\s*when\??\s*$/.test(text.trim().toLowerCase())) return "researching";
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
    if (areaMatch && !/^(home|the|my|a|an|two|three|few|next|this|january|february|march|april|may|june|july|august|september|october|november|december)\b/.test(areaMatch[1].trim())
      && !/\b(weeks?|months?|days?)\b/.test(areaMatch[1])) {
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
    const budget = parseBudget(withoutPhone);
    if (budget && budget.amountNgn >= 100_000 && budget.amountNgn <= 100_000_000) {
      // A later amount is a correction, e.g. "$500-1000" then "500k to 1m naira".
      slots.budgetNgn = budget.amountNgn;
      slots.budgetBand = budgetBandFor(budget.amountNgn);
      slots.budgetNote = budget.note;
    }
  }

  const timeline = parseTimeline(utterance);
  if (timeline) {
    slots.timeline = timeline;
    slots.timelineNote = utterance.trim().slice(0, 80);
  }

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

type QuestionKey =
  | "propertyUse" | "area" | "ownership" | "landlordPermission"
  | "load" | "budget" | "timeline" | "name";

/**
 * Every question gets at most two asks: the plain question, then one rephrase
 * with concrete options. After that the answer is accepted as vague or the
 * slot is skipped for the engineer, so a caller can never be looped on the
 * same question because their wording did not match a parser.
 */
const QUESTIONS: Record<QuestionKey, { text: string; retry: string }> = {
  propertyUse: {
    text: "Are you looking to power your home or your business?",
    retry: "Is this for your house, or for a shop or office?",
  },
  area: {
    text: "Which area is the property in?",
    retry: "What area should our engineer come to, for example Lekki, Ikeja or Surulere?",
  },
  ownership: {
    text: "Do you own the property, or are you renting?",
    retry: "Are you the owner of the property, or a tenant there?",
  },
  landlordPermission: {
    text: "Has your landlord agreed to a solar installation on the roof?",
    retry: "Has your landlord said yes to putting solar panels on the roof, or not yet?",
  },
  load: {
    text: "What do you most need to power? For example fridge, air conditioners, pumping machine, lights.",
    retry: "Which appliances must the solar carry? Fridge, freezer, air conditioners, pumping machine, or mainly lights and fans?",
  },
  budget: {
    text: "What budget range are you working with for the full system, so we size it to what fits?",
    retry: "A rough range is fine, in naira or dollars. For example 500k to 1 million, 1 to 2 million, or above that. What range fits?",
  },
  timeline: {
    text: "How soon are you hoping to have it installed?",
    retry: "No problem. Roughly, is it this week, this month, in the next few months, or are you just researching for now?",
  },
  name: {
    text: "May I have your name for the visit booking?",
    retry: "What name should I put on the visit booking? Your first name is fine.",
  },
};

export class Qualifier {
  slots: LeadSlots = emptySlots();
  private confirmStage: "none" | "awaiting-confirm" | "done" = "none";
  private asked = new Map<QuestionKey, number>();
  private skipped = new Set<QuestionKey>();
  private lastQuestionKey?: QuestionKey | "visit" | "confirm";
  private visitOffers = 0;
  private visitChanges = 0;
  private confirmAttempts = 0;
  private priceRefusals = 0;
  bookingId?: string;

  constructor(
    private installerName = "SunPeak Solar",
    private agentName = "Ada",
    private extractor?: { extract(slots: LeadSlots, utterance: string): Promise<LeadSlots> },
  ) {}

  /** Async path used by the server. LLM extraction falls back to rules. */
  async handleAsync(utterance: string): Promise<TurnResult> {
    if (this.extractor) await this.extractor.extract(this.slots, utterance.trim());
    return this.handle(utterance, true);
  }

  greeting(): string {
    // The greeting already asks the first question, so an unclear first
    // answer gets the rephrase, not the same wording again.
    if (!this.asked.has("propertyUse")) this.asked.set("propertyUse", 1);
    this.lastQuestionKey = "propertyUse";
    return (
      `Hello, thank you for calling ${this.installerName}. This is ${this.agentName}, ` +
      `an AI assistant. This call may be recorded for quality. ` +
      `Are you looking to power your home or your business?`
    );
  }

  /** Handle one caller utterance, return what to say next. */
  handle(utterance: string, alreadyExtracted = false): TurnResult {
    const text = utterance.trim();
    if (!alreadyExtracted) extractSlots(this.slots, text);
    const lower = text.toLowerCase();
    this.acceptContextualAnswer(text);

    if (this.confirmStage === "awaiting-confirm") {
      if (/\b(yes|correct|confirm|that is right|that's right|ok|okay|sure|fine)\b/.test(lower)) {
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
      if (/\b(no|wrong|change|not correct)\b/.test(lower)) {
        this.visitChanges += 1;
        if (this.visitChanges >= 2) return this.engineerWillCall();
        this.confirmStage = "none";
        this.slots.visitSlot = undefined;
        this.visitOffers = 1;
        this.lastQuestionKey = "visit";
        return this.result("No problem. Would tomorrow morning at 10, or tomorrow afternoon at 2, work better?", false);
      }
      // Unclear confirmation: rephrase once, then hand to the engineer
      // instead of asking "is that correct?" on a loop.
      this.confirmAttempts += 1;
      if (this.confirmAttempts >= 2) return this.engineerWillCall();
      this.lastQuestionKey = "confirm";
      return this.result(
        `Sorry, should I book the site visit for ${this.slots.visitSlot}? Please say yes, or no if you want a different time.`,
        false,
      );
    }

    let prefix = "";
    if (ASKS_PRICE.test(lower) && !this.slots.budgetBand && !this.skipped.has("budget")) {
      const count = this.asked.get("budget") ?? 0;
      const refusal =
        "I cannot give an exact price on this call, because the right system depends on your load and your roof. " +
        "That is what the free site visit is for. ";
      if (count >= 2) {
        this.applyFallback("budget", text);
        prefix = refusal + "I will note the budget for our engineer to discuss with you. ";
      } else {
        this.asked.set("budget", count + 1);
        this.lastQuestionKey = "budget";
        const ask = count === 1
          ? QUESTIONS.budget.retry
          : "So I can guide you well, what budget range are you working with?";
        return this.result(refusal + ask, false);
      }
    } else if (ASKS_PRICE.test(lower) && this.priceRefusals === 0) {
      this.priceRefusals += 1;
      prefix = "I cannot give an exact price on this call; the free site visit is where we size it and quote properly. ";
    }

    // Qualification questions, with the two-ask guard. A slot that is still
    // unfilled after its rephrase is accepted as vague or skipped in this
    // same turn, and the conversation moves on.
    for (;;) {
      const key = this.nextQuestionKey();
      if (!key) break;
      const count = this.asked.get(key) ?? 0;
      if (count >= 2) {
        this.applyFallback(key, text);
        if (!prefix) prefix = "No problem, I will note that for our engineer. ";
        continue;
      }
      this.asked.set(key, count + 1);
      this.lastQuestionKey = key;
      return this.result(prefix + (count === 1 ? QUESTIONS[key].retry : QUESTIONS[key].text), false);
    }

    // All qualification slots filled or skipped: offer / confirm the visit.
    if (!this.slots.visitSlot) {
      if (this.visitOffers >= 2) {
        this.slots.visitSlot = "a time to be agreed with our engineer";
      } else {
        const first = this.visitOffers === 0;
        this.visitOffers += 1;
        this.lastQuestionKey = "visit";
        return this.result(
          prefix + (first
            ? "Thank you. Based on what you have told me, the next step is a free site visit so we can size the system properly. " +
              "Would tomorrow morning at 10, or tomorrow afternoon at 2, work for you?"
            : "Which visit time is better for you, tomorrow at 10 in the morning, or tomorrow at 2 in the afternoon?"),
          false,
        );
      }
    }
    this.confirmStage = "awaiting-confirm";
    this.confirmAttempts = 0;
    this.lastQuestionKey = "confirm";
    return this.result(
      prefix +
      `Let me confirm: site visit ${this.slots.visitSlot} at your ${this.slots.propertyType ?? this.slots.propertyUse ?? "property"}` +
      `${this.slots.area ? ` in ${this.slots.area}` : ""}` +
      `${this.slots.name ? `, for ${this.slots.name}` : ""}. Is that correct?`,
      false,
    );
  }

  /** Short answers to the question just asked, e.g. a bare name or area. */
  private acceptContextualAnswer(text: string): void {
    const words = text.replace(/[.!?]+$/, "").trim().split(/\s+/).filter(Boolean);
    if (words.length === 0 || words.length > 4) return;
    if (!words.every((w) => /^[A-Za-z][A-Za-z'-]*$/.test(w))) return;
    const lower = text.toLowerCase();
    if (/\b(yes|no|ok|okay|sure|soon|when|whenever|later|home|business|house|shop|office|own|renting|rented|budget|price|how much|today|tomorrow|morning|afternoon|week|month|fridge|freezer|lights?|fans?|pumping|machine)\b/.test(lower)) return;
    const title = words.map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(" ");
    if (this.lastQuestionKey === "name" && !this.slots.name) this.slots.name = title;
    if (this.lastQuestionKey === "area" && !this.slots.area) {
      this.slots.area = title.replace(/^In /, "");
    }
  }

  /** Accept a vague answer or skip the slot. Never ask a third time. */
  private applyFallback(key: QuestionKey, text: string): void {
    this.skipped.add(key);
    if (key === "timeline" && !this.slots.timeline) {
      this.slots.timeline = "researching";
      this.slots.timelineNote = `vague answer: ${text.slice(0, 80)}`;
    }
    if (key === "budget" && !this.slots.budgetBand) {
      this.slots.budgetNote = `not stated clearly: ${text.slice(0, 80)}`;
    }
  }

  private engineerWillCall(): TurnResult {
    this.confirmStage = "done";
    return this.result(
      "No problem. I have noted everything, and our engineer will call you to agree a visit time and confirm the details. " +
      `Thank you for calling ${this.installerName}.`,
      true,
    );
  }

  private nextQuestionKey(): QuestionKey | undefined {
    const s = this.slots;
    const open = (key: QuestionKey, filled: boolean) => !filled && !this.skipped.has(key);
    if (open("propertyUse", Boolean(s.propertyUse))) return "propertyUse";
    if (open("area", Boolean(s.area))) return "area";
    if (open("ownership", Boolean(s.ownership))) return "ownership";
    if (s.ownership === "rented" && open("landlordPermission", s.landlordPermission !== undefined)) {
      return "landlordPermission";
    }
    if (open("load", s.load.items.length > 0)) return "load";
    if (open("budget", Boolean(s.budgetBand))) return "budget";
    if (open("timeline", Boolean(s.timeline))) return "timeline";
    if (open("name", Boolean(s.name))) return "name";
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
      `Budget: ${s.budgetNgn ? `₦${s.budgetNgn.toLocaleString("en-NG")}` : "?"} (${s.budgetBand ?? "unknown band"})` +
        (s.budgetNote ? `, caller said: ${s.budgetNote}` : ""),
      `Timeline: ${s.timeline ?? "unknown"}` + (s.timelineNote ? `, caller said: ${s.timelineNote}` : ""),
      `Visit: ${s.visitSlot ?? "not booked"}${s.visitConfirmed ? `, confirmed, ref ${this.bookingId}` : ""}`,
      `Why: ${score.reasons.join("; ") || "little signal yet"}`,
    ];
    if (score.flags.length) lines.push(`Flags: ${score.flags.join("; ")}`);
    lines.push(`Next action: ${score.band === "hot" ? "call within 5 minutes" : score.band === "warm" ? "call same day" : "nurture, send guide"}`);
    return lines.join("\n");
  }
}
