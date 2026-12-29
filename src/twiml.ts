/**
 * TwiML returned by the voice webhook on the Twilio number.
 * <Connect><ConversationRelay> hands the call to our WebSocket server;
 * Twilio handles speech-to-text and text-to-speech from there.
 */

export interface TwimlOptions {
  /** Public wss:// URL of the relay endpoint, e.g. wss://host/relay */
  relayUrl: string;
  welcomeGreeting: string;
  language?: string;
  voice?: string;
  ttsProvider?: string;
  transcriptionProvider?: string;
}

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildTwiml(opts: TwimlOptions): string {
  const attrs: Array<[string, string | undefined]> = [
    ["url", opts.relayUrl],
    ["welcomeGreeting", opts.welcomeGreeting],
    ["language", opts.language ?? "en-US"],
    ["voice", opts.voice],
    ["ttsProvider", opts.ttsProvider],
    ["transcriptionProvider", opts.transcriptionProvider],
    ["interruptible", "any"],
    ["dtmfDetection", "true"],
  ];
  const rendered = attrs
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${k}="${esc(v as string)}"`)
    .join(" ");
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<Response>`,
    `  <Connect>`,
    `    <ConversationRelay ${rendered} />`,
    `  </Connect>`,
    `</Response>`,
    ``,
  ].join("\n");
}
