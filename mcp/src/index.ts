#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createFrameAnnoServer } from "./server.js";

const server = createFrameAnnoServer({
  baseUrl: process.env.FRAMEANNO_URL || "https://frameanno.com",
  apiKey: process.env.FRAMEANNO_API_KEY || "",
});
await server.connect(new StdioServerTransport());
