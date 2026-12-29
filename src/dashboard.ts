export interface DashboardLead {
  callSid: string; from?: string; startedAt: string; finished: boolean;
  slots: any; summary: string; transcript: Array<{ who: string; text: string }>;
  score?: { score: number; band: string; reasons: string[]; flags: string[] };
  bookingId?: string;
}
export const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const money = (n?: number) => n ? `NGN ${n.toLocaleString("en-NG")}` : "not stated";

export function demoLeads(): DashboardLead[] {
  const base = { finished: true, from: "+2348000000000" };
  return [
    { ...base, callSid: "demo-hot", startedAt: new Date().toISOString(), bookingId: "RV-DEMO01",
      slots: { name: "Chidi Okafor (demo)", callbackNumber: "08030000000", propertyUse: "home", propertyType: "duplex", area: "Lekki", ownership: "owned", load: { items: ["fridge", "freezer", "air conditioner", "pumping machine"], airConditioners: 3, monthlyEnergySpendNgn: 250000 }, budgetNgn: 3500000, budgetBand: "2m-4m", timeline: "this-month", visitSlot: "tomorrow 10:00am", visitConfirmed: true },
      score: { score: 91, band: "hot", reasons: ["budget 2m-4m", "install this month", "owns property", "in service area (Lekki)"], flags: [] },
      summary: "Demo lead. Next action: call within 5 minutes.",
      transcript: [{ who: "agent", text: "Hello, thank you for calling SunPeak Solar. This is Ada, an AI assistant." }, { who: "caller", text: "Duplex in Lekki, I own it. Fridge, freezer, 3 ACs and pumping machine." }, { who: "agent", text: "Site visit tomorrow 10:00am, confirmed. Booking reference RV-DEMO01." }] },
    { ...base, callSid: "demo-warm", startedAt: new Date().toISOString(),
      slots: { name: "Amina Bello (demo)", propertyUse: "business", propertyType: "shop", area: "Ikeja", ownership: "rented", landlordPermission: true, load: { items: ["fridge", "lights", "fan"] }, budgetNgn: 1500000, budgetBand: "1m-2m", timeline: "1-3-months" },
      score: { score: 58, band: "warm", reasons: ["budget 1m-2m", "renter with landlord permission"], flags: [] },
      summary: "Demo lead. Next action: call same day.",
      transcript: [{ who: "caller", text: "Shop in Ikeja, landlord has agreed." }] },
  ];
}

export function renderDashboard(leads: DashboardLead[], opts: { demo?: boolean; installerName?: string } = {}): string {
  const hot = leads.filter((l) => l.score?.band === "hot").length;
  const booked = leads.filter((l) => l.slots?.visitConfirmed).length;
  const cards = leads.map((l) => {
    const s = l.slots ?? {}; const band = l.score?.band ?? "cold";
    return `<article class="card" data-band="${esc(band)}">
      <header><div><h2>${esc(s.name ?? "Unknown caller")}</h2><p>${esc(s.area ?? "Area unknown")} · ${esc(s.propertyType ?? s.propertyUse ?? "property")} · ${esc(s.ownership ?? "ownership unknown")}</p></div>
      <span class="badge ${esc(band)}">${esc(l.score?.score ?? 0)}/100 ${esc(band)}</span></header>
      <dl>
        <div><dt>Budget</dt><dd>${esc(money(s.budgetNgn))} (${esc(s.budgetBand ?? "unknown")})${s.budgetNote ? ` · ${esc(s.budgetNote)}` : ""}</dd></div>
        <div><dt>Timeline</dt><dd>${esc(s.timeline ?? "unknown")}${s.timelineNote ? ` · ${esc(s.timelineNote)}` : ""}</dd></div>
        <div><dt>Load</dt><dd>${esc((s.load?.items ?? []).join(", ") || "not stated")}${s.load?.airConditioners ? ` · ${esc(s.load.airConditioners)} AC` : ""}</dd></div>
        <div><dt>Visit</dt><dd>${esc(s.visitSlot ?? "not booked")}${s.visitConfirmed ? ` · confirmed ${esc(l.bookingId ?? "")}` : ""}</dd></div>
        <div><dt>Callback</dt><dd>${esc(s.callbackNumber ?? l.from ?? "unknown")}</dd></div>
        <div><dt>Status</dt><dd>${l.finished ? "call finished" : "call live"}</dd></div>
      </dl>
      ${l.score?.reasons?.length ? `<p class="why"><strong>Why:</strong> ${esc(l.score.reasons.join("; "))}</p>` : ""}
      ${l.score?.flags?.length ? `<p class="flag"><strong>Flags:</strong> ${esc(l.score.flags.join("; "))}</p>` : ""}
      <details><summary>Transcript and installer summary</summary><pre>${esc(l.summary)}</pre>
      ${l.transcript.map((t) => `<p><strong>${esc(t.who)}:</strong> ${esc(t.text)}</p>`).join("")}</details>
    </article>`;
  }).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Revore Voice Qualifier leads</title><style>
*{box-sizing:border-box}body{margin:0;font-family:Inter,system-ui,sans-serif;background:#0b1220;color:#eef2ff}
main{max-width:1120px;margin:auto;padding:32px 20px 56px}.hero{display:flex;justify-content:space-between;gap:20px;flex-wrap:wrap;align-items:end}
h1{font-size:clamp(32px,6vw,64px);line-height:.95;margin:8px 0}.eyebrow{color:#fbbf24;font-weight:800;letter-spacing:.14em;text-transform:uppercase}
.sub{color:#aab6d3;max-width:680px;font-size:18px}.actions a{display:inline-block;background:#f59e0b;color:#111827;padding:13px 18px;border-radius:999px;font-weight:800;text-decoration:none;margin:4px}
.actions a.ghost{background:transparent;color:#eef2ff;border:1px solid #334155}.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:14px;margin:28px 0}
.stat,.card{background:#111a2e;border:1px solid #24324f;border-radius:20px;padding:20px}.stat b{font-size:36px;display:block}.stat span{color:#94a3b8}
.filters button{background:#1e293b;color:#e2e8f0;border:1px solid #334155;border-radius:999px;padding:9px 14px;margin:0 6px 16px 0;cursor:pointer}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px}.card header{display:flex;justify-content:space-between;gap:12px}.card h2{margin:0}.card p{color:#aab6d3}
.badge{height:max-content;padding:7px 10px;border-radius:999px;font-weight:800;text-transform:uppercase;font-size:12px}.hot{background:#7f1d1d;color:#fecaca}.warm{background:#713f12;color:#fde68a}.cold{background:#1e3a5f;color:#bfdbfe}
dl{display:grid;grid-template-columns:1fr 1fr;gap:12px}dt{color:#7c8db0;font-size:12px;text-transform:uppercase;letter-spacing:.08em}dd{margin:3px 0 0}.flag{color:#fca5a5!important}pre{white-space:pre-wrap;background:#0b1220;padding:14px;border-radius:12px}.empty{padding:48px;text-align:center;color:#aab6d3}.demo{background:#422006;border:1px solid #92400e;padding:12px 16px;border-radius:14px}
</style></head><body><main>
<p class="eyebrow">Revore Voice Qualifier</p><div class="hero"><div><h1>Missed calls become<br>booked site visits.</h1>
<p class="sub">${esc(opts.installerName ?? "SunPeak Solar")} lead inbox. Ada answers, qualifies budget, property, load and timeline before any quote, then books and scores the lead.</p></div>
<div class="actions"><a href="/judge">Judge call trigger</a><a class="ghost" href="/leads?demo=1">View demo leads</a><a class="ghost" href="/api/leads">JSON</a></div></div>
${opts.demo ? `<p class="demo">Demo data shown for screenshots and judging. Real calls replace this view at /leads.</p>` : ""}
<section class="stats"><div class="stat"><b>${leads.length}</b><span>leads captured</span></div><div class="stat"><b>${hot}</b><span>hot leads</span></div><div class="stat"><b>${booked}</b><span>visits booked</span></div><div class="stat"><b>&lt;5 min</b><span>target first response</span></div></section>
<div class="filters"><button data-f="all">All</button><button data-f="hot">Hot</button><button data-f="warm">Warm</button><button data-f="cold">Cold</button></div>
<section class="grid">${cards || `<div class="card empty"><h2>No leads yet</h2><p>Call the demo number or use the judge trigger. Qualified leads will appear here with score, visit and transcript.</p></div>`}</section>
</main><script>document.querySelectorAll('[data-f]').forEach(b=>b.onclick=()=>document.querySelectorAll('.card[data-band]').forEach(c=>c.style.display=b.dataset.f==='all'||c.dataset.band===b.dataset.f?'':'none'))</script>
</body></html>`;
}

export function renderJudgePage(message = ""): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Judge call trigger</title>
<style>body{margin:0;font-family:system-ui;background:#0b1220;color:#eef2ff}main{max-width:640px;margin:auto;padding:40px 20px}h1{font-size:44px;line-height:1}label{display:block;margin:18px 0 6px;font-weight:700}input{width:100%;padding:14px;border-radius:12px;border:1px solid #334155;background:#111a2e;color:white}button{margin-top:22px;background:#f59e0b;border:0;padding:14px 20px;border-radius:999px;font-weight:800;cursor:pointer}.note,.msg{color:#aab6d3;line-height:1.5}.msg{background:#111a2e;border:1px solid #24324f;padding:16px;border-radius:14px}.hp{display:none}</style></head>
<body><main><p>REVORE VOICE QUALIFIER</p><h1>Ask Ada to call you.</h1>
<p class="note">For hackathon judges. Enter a phone number in international format. Mock-safe mode is on unless live calling is explicitly enabled by the owner, so this form cannot spend Twilio credit by accident.</p>
${message ? `<p class="msg">${esc(message)}</p>` : ""}
<form method="post" action="/judge/call">
<label for="name">Your name</label><input id="name" name="name" autocomplete="name" maxlength="60">
<label for="phone">Phone number</label><input id="phone" name="phone" placeholder="+2348012345678" autocomplete="tel" required>
<input class="hp" name="website" tabindex="-1" autocomplete="off">
<label><input type="checkbox" name="consent" value="yes" required style="width:auto"> I agree to receive one demo call about solar qualification.</label>
<button type="submit">Request demo call</button></form>
<p class="note"><a href="/leads?demo=1" style="color:#fbbf24">See the lead dashboard</a></p></main></body></html>`;
}
