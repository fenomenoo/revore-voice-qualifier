import { createServer, IncomingMessage, Server, ServerResponse } from "http";
import { WebSocket, WebSocketServer } from "ws";
import { Qualifier } from "./qualifier";
import { buildTwiml } from "./twiml";
import { isValidTwilioSignature } from "./twilio-signature";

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

export function createApp(config: ServerConfig): { server: Server; calls: Map<string, CallRecord> } {
  const calls = new Map<string, CallRecord>();

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "revore-voice-qualifier" }));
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
      const greeting = new Qualifier(config.installerName, config.agentName).greeting();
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
    if (url.pathname === "/leads") {
      const leads = [...calls.values()].map((c) => ({
        callSid: c.callSid,
        from: c.from,
        startedAt: c.startedAt,
        finished: c.finished,
        slots: c.qualifier.slots,
        summary: c.qualifier.summary(),
        transcript: c.transcript,
      }));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ leads }, null, 2));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found", routes: ["/health", "/twiml", "/leads", "ws /relay"] }));
  });

  const wss = new WebSocketServer({ server, path: "/relay" });

  wss.on("connection", (ws: WebSocket) => {
    let record: CallRecord | undefined;

    const speak = (text: string) => {
      record?.transcript.push({ who: "agent", text });
      ws.send(JSON.stringify({ type: "text", token: text, last: true }));
    };

    ws.on("message", (raw) => {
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
            qualifier: new Qualifier(config.installerName, config.agentName),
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
              qualifier: new Qualifier(config.installerName, config.agentName),
              finished: false,
            };
            calls.set(record.callSid, record);
          }
          record.transcript.push({ who: "caller", text: voicePrompt });
          const turn = record.qualifier.handle(voicePrompt);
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

  return { server, calls };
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
