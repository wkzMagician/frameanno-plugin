#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { LocalCallbacks } from "./local-webhook.js";
import { createFrameAnnoServer } from "./server.js";

const callbacks = new LocalCallbacks();
const server = createFrameAnnoServer({
  baseUrl: process.env.FRAMEANNO_URL || "https://frameanno.com",
  apiKey: process.env.FRAMEANNO_API_KEY || "",
  callbacks,
});
const transport = new StdioServerTransport();
transport.onclose = () => callbacks.close();
const close = () => { void server.close(); };
process.stdin.once("end", close);
process.once("SIGINT", close);
process.once("SIGTERM", close);
await server.connect(transport);
