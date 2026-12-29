import { test } from "node:test";
import assert from "node:assert/strict";
import { Qualifier, budgetBandFor, extractSlots, parseNaira, scoreLead } from "../src/qualifier";
import { emptySlots } from "../src/types";
import { buildTwiml } from "../src/twiml";

test("parseNaira handles million, k, plain and word amounts", () => {
  assert.equal(parseNaira("budget is 3.5 million"), 3_500_000);
  assert.equal(parseNaira("about 800k"), 800_000);
  assert.equal(parseNaira("₦1,500,000"), 1_500_000);
  assert.equal(parseNaira("two point five million naira"), 2_500_000);
  assert.equal(parseNaira("no money mentioned"), undefined);
});

test("budget bands", () => {
  assert.equal(budgetBandFor(500_000), "under-1m");
  assert.equal(budgetBandFor(1_500_000), "1m-2m");
  assert.equal(budgetBandFor(3_500_000), "2m-4m");
  assert.equal(budgetBandFor(6_000_000), "4m-plus");
});

test("extractSlots fills property, area, ownership, load", () => {
  const slots = emptySlots();
  extractSlots(slots, "It is a duplex in Lekki and I own the house");
  extractSlots(slots, "fridge, freezer, 3 air conditioners and pumping machine");
  assert.equal(slots.propertyUse, "home");
  assert.equal(slots.propertyType, "duplex");
  assert.equal(slots.area, "Lekki");
  assert.equal(slots.ownership, "owned");
  assert.deepEqual(slots.load.items, ["fridge", "freezer", "air conditioner", "pumping machine"]);
  assert.equal(slots.load.airConditioners, 3);
});

test("full flow qualifies, refuses quote, books and confirms twice", () => {
  const q = new Qualifier();
  const lines = [
    "I need solar for my home",
    "A duplex in Lekki, I own it",
    "Fridge, freezer, 3 air conditioners, pumping machine and lights",
    "How much will it cost?",
    "My budget is around 3.5 million naira",
    "This month if possible",
    "My name is Chidi Okafor",
    "Tomorrow morning at 10",
    "Yes, that is correct",
  ];
  const replies = lines.map((l) => q.handle(l));
  assert.match(replies[3].reply, /cannot give an exact price/);
  assert.match(replies[7].reply, /Let me confirm/);
  const last = replies[replies.length - 1];
  assert.equal(last.done, true);
  assert.equal(last.slots.visitConfirmed, true);
  assert.equal(last.slots.budgetBand, "2m-4m");
  assert.equal(last.score.band, "hot");
  assert.ok(q.bookingId?.startsWith("RV-"));
});

test("renter without permission is flagged, still captured", () => {
  const slots = emptySlots();
  extractSlots(slots, "I am renting a flat in Ikeja, landlord has not agreed");
  const score = scoreLead(slots);
  assert.equal(slots.ownership, "rented");
  assert.equal(slots.landlordPermission, false);
  assert.ok(score.flags.some((f) => f.includes("renter")));
});

test("cold lead scores low", () => {
  const slots = emptySlots();
  extractSlots(slots, "Just researching for my shop, budget 400k, no rush");
  const score = scoreLead(slots);
  assert.equal(score.band, "cold");
});

test("twiml connects conversation relay with escaped greeting", () => {
  const twiml = buildTwiml({
    relayUrl: "wss://example.com/relay",
    welcomeGreeting: "Hello & welcome",
  });
  assert.match(twiml, /<ConversationRelay url="wss:\/\/example\.com\/relay"/);
  assert.match(twiml, /welcomeGreeting="Hello &amp; welcome"/);
  assert.match(twiml, /interruptible="any"/);
});
