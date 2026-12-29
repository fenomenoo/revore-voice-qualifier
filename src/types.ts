/**
 * Structured qualification slots for one solar lead.
 * Every field starts empty and is filled as the caller answers.
 * The agent never quotes a price: it qualifies, then books a site visit.
 */

export type PropertyUse = "home" | "business";
export type Ownership = "owned" | "rented";
export type BudgetBand = "under-1m" | "1m-2m" | "2m-4m" | "4m-plus";
export type Timeline = "this-week" | "this-month" | "1-3-months" | "researching";
export type LeadBand = "hot" | "warm" | "cold";

export interface LoadProfile {
  /** Appliances named by the caller, e.g. ["fridge", "air conditioner"]. */
  items: string[];
  /** Count of air conditioners if stated. */
  airConditioners?: number;
  /** Rough monthly spend on fuel / grid in naira, if stated. */
  monthlyEnergySpendNgn?: number;
}

export interface LeadSlots {
  propertyUse?: PropertyUse;
  propertyType?: string; // flat, duplex, shop, office, ...
  ownership?: Ownership;
  /** Renter has landlord permission to install. */
  landlordPermission?: boolean;
  area?: string;
  load: LoadProfile;
  budgetNgn?: number;
  budgetBand?: BudgetBand;
  /** Original budget wording, e.g. a range or a dollar amount, for the installer. */
  budgetNote?: string;
  timeline?: Timeline;
  /** Original timeline wording when it was vague, for the installer. */
  timelineNote?: string;
  name?: string;
  callbackNumber?: string;
  visitSlot?: string;
  visitConfirmed?: boolean;
}

export interface LeadScore {
  score: number; // 0-100
  band: LeadBand;
  reasons: string[];
  flags: string[]; // disqualifiers / cautions, lead is still captured
}

export interface TurnResult {
  /** Text the agent should speak next. */
  reply: string;
  /** True when qualification + booking are complete. */
  done: boolean;
  slots: LeadSlots;
  score: LeadScore;
}

/** Areas the fictional demo installer serves. */
export const SERVICE_AREAS = ["lekki", "ajah", "ikeja", "surulere", "yaba", "ikoyi", "victoria island"];

export function emptySlots(): LeadSlots {
  return { load: { items: [] } };
}
