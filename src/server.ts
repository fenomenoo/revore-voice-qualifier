import { createServer, IncomingMessage, Server, ServerResponse } from "http";
import { WebSocket, WebSocketServer } from "ws";
import { Qualifier } from "./qualifier";
import { buildTwiml } from "./twiml";
import { isValidTwilioSignature } from "./twilio-signature";
import { createExtractor, SlotExtractor } from "./extractor";
import { DashboardLead, demoLeads, renderDashboard, renderJudgePage } from "./dashboard";
import { scoreLead } from "./qualifier";

/**
 * Revore Voice Qualifier server.
 *
 * HTTP:
 *   GET  /health  -> { ok: true }
 *   GET|POST /twiml -> TwiML that connects the call to Conversation Relay
 *   GET  /leads   -> summaries of calls handled since boot (demo only)
 *
 * WebSocket /relay (Twilio Conversation Relay protocol):
 *   in : { type: "setup", callSid, from, to, ... }
 *        { type: "prompt", voicePrompt, last }
 *        { type: "interrupt", utteranceUntilInterrupt }
 *        { type: "dtmf", digit }
 *        { type: "error", description }
 *   out: { type: "text", token, last: true }   (speak this)
 *        { type: "end", handoffData }          (hang up / hand back)
 */

export interface ServerConfig {
  port: number;
  publicBaseUrl?: string;
  installerName: string;
  agentName: string;
  language: string;
  voice?: string;
  ttsProvider?: string;
  transcriptionProvider?: string;
  twilioAuthToken?: string;
  extractor?: SlotExtractor;
  judgeCallMode?: "mock" | "live";
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return {
    port: parseInt(env.PORT ?? "8080", 10),
    publicBaseUrl: env.PUBLIC_BASE_URL || undefined,
    installerName: env.INSTALLER_NAME ?? "SunPeak Solar",
    agentName: env.AGENT_NAME ?? "Ada",
    language: env.RELAY_LANGUAGE ?? "en-US",
    voice: env.RELAY_VOICE || undefined,
    ttsProvider: env.TTS_PROVIDER || undefined,
    transcriptionProvider: env.TRANSCRIPTION_PROVIDER || undefined,
    twilioAuthToken: env.TWILIO_AUTH_TOKEN || undefined,
    extractor: createExtractor(env),
    judgeCallMode: env.JUDGE_CALL_MODE === "live" ? "live" : "mock",
  };
}

interface CallRecord {
  callSid: string;
  from?: string;
  startedAt: string;
  transcript: Array<{ who: "caller" | "agent"; text: string }>;
  qualifier: Qualifier;
  finished: boolean;
}

export interface JudgeRequest { name: string; phone: string; consent: boolean; honeypot?: string; }
export function validateJudgeRequest(input: Partial<JudgeRequest>): { ok: true; value: JudgeRequest } | { ok: false; error: string } {
  const phone = String(input.phone ?? "").replace(/[\s()-]/g, "");
  if (input.honeypot) return { ok: false, error: "Request rejected." };
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) return { ok: false, error: "Enter phone in international format, for example +2348012345678." };
  if (!input.consent) return { ok: false, error: "Consent is required for one demo call." };
  return { ok: true, value: { name: String(input.name ?? "").trim().slice(0, 60), phone, consent: true } };
}

export function createApp(config: ServerConfig): { server: Server; calls: Map<string, CallRecord>; judgeTriggers: Array<{ id: string; phone: string; name: string; mode: string; status: string; at: string }> } {
  const calls = new Map<string, CallRecord>();
  const judgeTriggers: Array<{ id: string; phone: string; name: string; mode: string; status: string; at: string }> = [];
  const judgeHits = new Map<string, number[]>();

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "revore-voice-qualifier", leads: calls.size, activeSessions: [...calls.values()].filter((c) => !c.finished).length, extractor: config.extractor?.name ?? "rules", judgeCallMode: config.judgeCallMode ?? "mock" }));
      return;
    }
    if (url.pathname === "/twiml") {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c as Buffer));
      req.on("end", () => {
        const params: Record<string, string> = {};
        const body = Buffer.concat(chunks).toString("utf8");
        if ((req.headers["content-type"] ?? "").includes("application/x-www-form-urlencoded")) {
          for (const [k, v] of new URLSearchParams(body)) params[k] = v;
        }
        const proto = (req.headers["x-forwarded-proto"] as string) || "https";
        const fullUrl = config.publicBaseUrl ? `${config.publicBaseUrl.replace(/\/$/, "")}/twiml` : `${proto}://${req.headers.host}/twiml`;
        const sig = req.headers["x-twilio-signature"] as string | undefined;
        if (!isValidTwilioSignature(config.twilioAuthToken, sig, fullUrl, params)) {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "invalid Twilio signature" }));
          return;
        }
      const host = req.headers.host ?? `localhost:${config.port}`;
      const base = config.publicBaseUrl ?? `https://${host}`;
      const relayUrl = `${base.replace(/^http/, "ws")}/relay`;
      const greeting = new Qualifier(config.installerName, config.agentName, config.extractor).greeting();
      const twiml = buildTwiml({
        relayUrl,
        welcomeGreeting: greeting,
        language: config.language,
        voice: config.voice,
        ttsProvider: config.ttsProvider,
        transcriptionProvider: config.transcriptionProvider,
      });
      res.writeHead(200, { "Content-Type": "text/xml" });
      res.end(twiml);
      });
      return;
    }
    const leadList = (): DashboardLead[] => [...calls.values()].map((c) => ({
      callSid: c.callSid, from: c.from, startedAt: c.startedAt, finished: c.finished,
      slots: c.qualifier.slots, summary: c.qualifier.summary(), transcript: c.transcript,
      score: scoreLead(c.qualifier.slots), bookingId: c.qualifier.bookingId,
    }));
    if (url.pathname === "/" || url.pathname === "/leads") {
      const demo = url.searchParams.get("demo") === "1";
      const leads = demo && calls.size === 0 ? demoLeads() : leadList();
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(renderDashboard(leads, { demo, installerName: config.installerName }));
      return;
    }
    if (url.pathname === "/api/leads") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ leads: leadList(), judgeTriggers }, null, 2));
      return;
    }
    if (url.pathname === "/judge" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(renderJudgePage());
      return;
    }
    if (url.pathname === "/judge/call" && req.method === "POST") {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c as Buffer));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const params = new URLSearchParams(body);
        let json: any = {};
        try { json = JSON.parse(body || "{}"); } catch { /* form body */ }
        const checked = validateJudgeRequest({
          name: params.get("name") ?? json.name,
          phone: params.get("phone") ?? json.phone,
          consent: params.get("consent") === "yes" || json.consent === true,
          honeypot: params.get("website") ?? json.website,
        });
        const wantsJson = (req.headers.accept ?? "").includes("application/json");
        if (!checked.ok) {
          res.writeHead(400, { "Content-Type": wantsJson ? "application/json" : "text/html; charset=utf-8" });
          res.end(wantsJson ? JSON.stringify({ ok: false, error: checked.error }) : renderJudgePage(checked.error));
          return;
        }
        const ip = String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "unknown").split(",")[0];
        const now = Date.now();
        const hits = (judgeHits.get(ip) ?? []).filter((t) => now - t < 3600_000);
        if (hits.length >= 5) {
          res.writeHead(429, { "Content-Type": wantsJson ? "application/json" : "text/html; charset=utf-8" });
          res.end(wantsJson ? JSON.stringify({ ok: false, error: "Too many demo requests. Try again later." }) : renderJudgePage("Too many demo requests. Try again later."));
          return;
        }
        hits.push(now); judgeHits.set(ip, hits);
        // Mock-safe by design: no Twilio API call, no charge, no secret needed.
        // Live mode is a deliberate owner switch after number, credit and
        // consent checks. Until that wiring is approved this records intent.
        const mode = config.judgeCallMode ?? "mock";
        const trigger = { id: `judge-${now.toString(36)}`, phone: checked.value.phone, name: checked.value.name, mode, status: mode === "mock" ? "mock-queued-no-charge" : "live-pending-owner-wiring", at: new Date().toISOString() };
        judgeTriggers.push(trigger);
        const message = mode === "mock"
          ? `Demo request recorded for ${checked.value.phone}. Mock-safe mode: no call was placed and no Twilio credit was spent. The owner enables live calling after number and credit checks.`
          : `Demo request recorded for ${checked.value.phone}. Live wiring is pending owner approval, so no call was placed yet.`;
        res.writeHead(202, { "Content-Type": wantsJson ? "application/json" : "text/html; charset=utf-8" });
        res.end(wantsJson ? JSON.stringify({ ok: true, ...trigger, message }) : renderJudgePage(message));
      });
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found", routes: ["/", "/health", "/twiml", "/leads", "/api/leads", "/judge", "POST /judge/call", "ws /relay"] }));
  });

  const wss = new WebSocketServer({ server, path: "/relay" });

  wss.on("connection", (ws: WebSocket) => {
    let record: CallRecord | undefined;

    const speak = (text: string) => {
      record?.transcript.push({ who: "agent", text });
      ws.send(JSON.stringify({ type: "text", token: text, last: true }));
    };

    ws.on("message", async (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return; // ignore non-JSON frames
      }

      switch (msg.type) {
        case "setup": {
          const callSid = String(msg.callSid ?? `local-${Date.now()}`);
          record = {
            callSid,
            from: typeof msg.from === "string" ? msg.from : undefined,
            startedAt: new Date().toISOString(),
            transcript: [],
            qualifier: new Qualifier(config.installerName, config.agentName, config.extractor),
            finished: false,
          };
          calls.set(callSid, record);
          // Greeting is spoken by Twilio via welcomeGreeting in the TwiML,
          // so we do not speak here or the caller hears it twice.
          record.transcript.push({ who: "agent", text: record.qualifier.greeting() });
          break;
        }
        case "prompt": {
          if (msg.last === false) break; // partial transcript, wait for final
          const voicePrompt = String(msg.voicePrompt ?? "").trim();
          if (!voicePrompt) break;
          if (!record) {
            // Prompt before setup (local tests): start an anonymous call.
            record = {
              callSid: `local-${Date.now()}`,
              startedAt: new Date().toISOString(),
              transcript: [],
              qualifier: new Qualifier(config.installerName, config.agentName, config.extractor),
              finished: false,
            };
            calls.set(record.callSid, record);
          }
          record.transcript.push({ who: "caller", text: voicePrompt });
          const turn = await record.qualifier.handleAsync(voicePrompt);
          speak(turn.reply);
          if (turn.done) {
            record.finished = true;
            ws.send(
              JSON.stringify({
                type: "end",
                handoffData: JSON.stringify({
                  bookingId: record.qualifier.bookingId,
                  score: turn.score,
                  slots: turn.slots,
                }),
              }),
            );
          }
          break;
        }
        case "interrupt":
          // Caller barged in. The next prompt carries what they said;
          // nothing to send now.
          break;
        case "dtmf":
          speak("I heard a key press. Please just tell me in words, and I will note it down.");
          break;
        case "error":
          console.error("Conversation Relay error:", msg.description ?? msg);
          break;
        default:
          break;
      }
    });

    ws.on("close", () => {
      if (record && !record.finished) record.finished = true;
    });
  });

  return { server, calls, judgeTriggers } as { server: Server; calls: Map<string, CallRecord>; judgeTriggers: typeof judgeTriggers };
}

if (require.main === module) {
  const config = configFromEnv();
  const { server } = createApp(config);
  server.listen(config.port, () => {
    console.log(`Revore Voice Qualifier listening on http://localhost:${config.port}`);
    console.log(`  TwiML webhook : /twiml`);
    console.log(`  Relay socket  : ws://localhost:${config.port}/relay`);
    console.log(`  Leads (demo)  : /leads`);
  });
}
