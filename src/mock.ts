import { AddressInfo } from "net";
import WebSocket from "ws";
import { configFromEnv, createApp } from "./server";

/**
 * Local mock conversation. Boots the real server on an ephemeral port,
 * connects a fake Conversation Relay client, and plays a scripted caller
 * through the full qualification flow. No Twilio account, no charges.
 *
 * Run: npm run mock
 */

const CALLER_LINES = [
  "Hello, I need solar for my home. Generator is costing me too much.",
  "It is a duplex in Lekki, and I own the house.",
  "I need to power my fridge, freezer, 3 air conditioners, pumping machine and lights. I spend about 250k every month on fuel.",
  "How much will it cost?",
  "My budget is around 3.5 million naira.",
  "I want it installed this month if possible.",
  "My name is Chidi Okafor, my number is 08031234567.",
  "Tomorrow morning at 10 works for me.",
  "Yes, that is correct.",
];

async function main(): Promise<void> {
  const config = { ...configFromEnv(), port: 0 };
  const { server, calls } = createApp(config);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as AddressInfo).port;
  console.log(`Mock server on http://localhost:${port}\n`);

  // Show the TwiML Twilio would receive.
  const twiml = await (await fetch(`http://localhost:${port}/twiml`)).text();
  console.log("--- TwiML webhook response ---");
  console.log(twiml);

  const ws = new WebSocket(`ws://localhost:${port}/relay`);
  const replies: string[] = [];
  let ended = false;
  ws.on("message", (data: WebSocket.RawData) => {
    try {
      if (JSON.parse(data.toString()).type === "end") ended = true;
    } catch { /* ignore */ }
  });

  const nextReply = (): Promise<string> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out waiting for agent reply")), 5000);
      const onMessage = (data: WebSocket.RawData) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === "text") {
          clearTimeout(timer);
          ws.off("message", onMessage);
          resolve(msg.token as string);
        } else if (msg.type === "end") {
          ended = true;
        }
      };
      ws.on("message", onMessage);
    });

  await new Promise<void>((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });

  ws.send(JSON.stringify({
    type: "setup",
    callSid: "CA-mock-0001",
    from: "+2348031234567",
    to: "+15551234567",
    direction: "inbound",
  }));

  console.log("--- Mock call ---");
  console.log("AGENT (welcomeGreeting): Hello, thank you for calling SunPeak Solar...");

  for (const line of CALLER_LINES) {
    console.log(`CALLER: ${line}`);
    const replyPromise = nextReply();
    ws.send(JSON.stringify({ type: "prompt", voicePrompt: line, last: true }));
    const reply = await replyPromise;
    replies.push(reply);
    console.log(`AGENT: ${reply}`);
  }

  // Give the end frame a tick to arrive.
  await new Promise((r) => setTimeout(r, 100));
  ws.close();
  server.close();

  const record = calls.get("CA-mock-0001");
  console.log("\n--- Lead summary for the installer ---");
  console.log(record ? record.qualifier.summary() : "no call record");
  console.log(`\nSession ended cleanly: ${ended}`);

  const failures: string[] = [];
  if (!ended) failures.push("session did not end after confirmation");
  if (!record?.qualifier.slots.visitConfirmed) failures.push("visit not confirmed");
  if (record && record.qualifier.slots.budgetBand !== "2m-4m") failures.push("budget band wrong");
  if (failures.length) {
    console.error(`\nMOCK FAILED: ${failures.join("; ")}`);
    process.exit(1);
  }
  console.log("\nMOCK PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
