import { spawn } from "node:child_process";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { EventEmitter, once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { get as httpsGet } from "node:https";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const callbackLifetimeMs = 15 * 60 * 1000;
const maxBodyBytes = 5 * 1024 * 1024;

type CallbackStatus = "pending" | "verified" | "expired" | "unavailable";

interface Entry {
  path: string;
  secret: string;
  status: CallbackStatus;
  events: EventEmitter;
  sessionId?: string;
  timer?: NodeJS.Timeout;
}

interface Tunnel {
  origin: string;
  signal: AbortSignal;
  close(): void;
}

export interface CallbackLease {
  url: string;
  secret: string;
  bind(sessionId: string): CallbackStatus;
  close(): void;
}

type OpenTunnel = (localOrigin: string, healthPath: string, signal: AbortSignal) => Promise<Tunnel>;

class CloudflaredExited extends Error {}

async function openQuickTunnel(localOrigin: string, healthPath: string, signal: AbortSignal): Promise<Tunnel> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  try {
    return await launchQuickTunnel(localOrigin, healthPath, deadline);
  } catch (error) {
    if (!(error instanceof CloudflaredExited) || deadline.aborted) throw error;
    await delay(1_000, undefined, { signal: deadline });
    return launchQuickTunnel(localOrigin, healthPath, deadline);
  }
}

async function launchQuickTunnel(localOrigin: string, healthPath: string, deadline: AbortSignal): Promise<Tunnel> {
  deadline.throwIfAborted();
  const executable = process.env.FRAMEANNO_CLOUDFLARED_PATH || "cloudflared";
  const { FRAMEANNO_API_KEY: _apiKey, ...env } = process.env;
  const child = spawn(executable, ["tunnel", "--protocol", "http2", "--url", localOrigin], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const stopped = new AbortController();
  const ready = new EventEmitter();
  const startup = AbortSignal.any([deadline, stopped.signal]);
  let startupError: string | undefined;
  let startupStage = "建立隧道连接";
  const close = () => {
    child.kill();
    stopped.abort();
  };

  child.once("error", (error: NodeJS.ErrnoException) => {
    stopped.abort(error.code === "ENOENT"
      ? new Error("自动回调需要 cloudflared。请安装并加入 PATH，或设置 FRAMEANNO_CLOUDFLARED_PATH。")
      : error);
  });
  child.once("close", (code) => stopped.abort(new CloudflaredExited(
    `cloudflared 已退出（${code ?? "无退出码"}）。${startupError ? ` ${startupError}` : ""}`,
  )));
  let origin: string | undefined;
  let registered = false;
  for (const input of [child.stdout, child.stderr]) {
    createInterface({ input }).on("line", (line) => {
      const error = line.match(/\bERR (.+)/)?.[1];
      if (error) startupError = error.slice(0, 250);
      origin ??= line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)?.[0];
      registered ||= line.includes("Registered tunnel connection");
      // Looking up the hostname before the tunnel registers can cache an NXDOMAIN.
      if (origin && registered) ready.emit("url", origin);
    });
  }

  try {
    const [publicOrigin] = await once(ready, "url", { signal: startup }) as [string];
    const resolver = new Resolver({ timeout: 2_000, tries: 1 });
    const cloudflareResolver = new Resolver({ timeout: 2_000, tries: 1 });
    cloudflareResolver.setServers(["1.1.1.1"]);
    const hostname = new URL(publicOrigin).hostname;
    startupStage = "解析公网地址";
    while (!startup.aborted) {
      // A local resolver can still cache an NXDOMAIN for Cloudflare's newly assigned hostname.
      const [address] = await Promise.any([
        resolver.resolve4(hostname), cloudflareResolver.resolve4(hostname),
      ]).catch(() => []);
      if (!address) {
        await delay(750, undefined, { signal: startup });
        continue;
      }
      startupStage = "验证公网地址可达";
      const probeSignal = AbortSignal.any([startup, AbortSignal.timeout(3_000)]);
      const reachable = await new Promise<boolean>(resolve => {
        const probe = httpsGet(`${publicOrigin}${healthPath}`, {
          signal: probeSignal,
          family: 4,
          lookup: (_hostname, _options, callback) => callback(null, address, 4),
        }, response => {
          response.resume();
          resolve(response.statusCode === 204);
        });
        probe.once("error", () => resolve(false));
      });
      if (reachable) return { origin: publicOrigin, signal: stopped.signal, close };
      await delay(750, undefined, { signal: startup });
    }
    startup.throwIfAborted();
    throw new Error("公网回调地址不可达。");
  } catch (error) {
    const reason = stopped.signal.reason;
    close();
    if (deadline.aborted && deadline.reason?.name === "TimeoutError") {
      throw new Error(`cloudflared ${startupStage}超时，请重试或使用已有的 callback_url。`, { cause: error });
    }
    deadline.throwIfAborted();
    if (reason instanceof Error) throw reason;
    throw new Error("无法启动 cloudflared 公网回调地址。", { cause: error });
  }
}

export class LocalCallbacks {
  private readonly routes = new Map<string, Entry>();
  private readonly verifiedRoutes = new Map<string, Entry>();
  private readonly sessions = new Map<string, Entry>();
  private readonly shutdown = new AbortController();
  private idleTimer?: NodeJS.Timeout;
  private opening?: Promise<Tunnel>;
  private tunnel?: Tunnel;

  constructor(private readonly openTunnel: OpenTunnel = openQuickTunnel) {}

  async prepare(signal: AbortSignal): Promise<CallbackLease> {
    this.shutdown.signal.throwIfAborted();
    signal.throwIfAborted();
    clearTimeout(this.idleTimer);
    const entry: Entry = {
      path: `/review/${randomBytes(24).toString("hex")}`,
      secret: randomBytes(32).toString("hex"),
      status: "pending",
      events: new EventEmitter(),
    };
    this.routes.set(entry.path, entry);

    let cancel: (() => void) | undefined;
    try {
      if (!this.tunnel && !this.opening) {
        this.opening = this.startReceiver().finally(() => { this.opening = undefined; });
      }
      const tunnel = this.tunnel ?? await Promise.race([
        this.opening!,
        new Promise<never>((_, reject) => {
          cancel = () => reject(signal.reason);
          signal.addEventListener("abort", cancel, { once: true });
        }),
      ]);
      signal.throwIfAborted();
      tunnel.signal.throwIfAborted();
      return {
        url: `${tunnel.origin}${entry.path}`,
        secret: entry.secret,
        bind: (sessionId) => {
          entry.sessionId = sessionId;
          this.sessions.set(sessionId, entry);
          if (entry.status === "pending") {
            entry.timer = setTimeout(() => this.retire(entry, "expired"), callbackLifetimeMs).unref();
          } else {
            this.forgetLater(entry);
          }
          return entry.status;
        },
        close: () => this.retire(entry, "unavailable"),
      };
    } catch (error) {
      this.retire(entry, "unavailable");
      throw error;
    } finally {
      if (cancel) signal.removeEventListener("abort", cancel);
    }
  }

  status(sessionId: string): CallbackStatus | undefined {
    return this.sessions.get(sessionId)?.status;
  }

  async wait(sessionId: string, remainingMs: number, signal: AbortSignal): Promise<CallbackStatus | undefined> {
    const entry = this.sessions.get(sessionId);
    if (entry?.status !== "pending" || remainingMs <= 0) return entry?.status;
    const deadline = AbortSignal.timeout(remainingMs);
    try {
      await once(entry.events, "settled", { signal: AbortSignal.any([signal, deadline]) });
    } catch (error) {
      if (!deadline.aborted || signal.aborted) throw error;
    }
    return entry.status;
  }

  close(): void {
    this.shutdown.abort();
    clearTimeout(this.idleTimer);
    for (const entry of this.routes.values()) this.retire(entry, "unavailable");
    for (const entry of this.sessions.values()) clearTimeout(entry.timer);
    this.sessions.clear();
    this.verifiedRoutes.clear();
    this.tunnel?.close();
  }

  private async startReceiver(): Promise<Tunnel> {
    const healthPath = `/health/${randomBytes(16).toString("hex")}`;
    const http = createServer({ requestTimeout: 8_000, headersTimeout: 5_000 }, (req, res) => {
      if (req.method === "GET" && req.url === healthPath) {
        res.writeHead(204).end();
        return;
      }
      void this.receive(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(400).end();
      });
    });
    const closeHttp = () => {
      http.close();
      http.closeAllConnections();
    };

    try {
      const listening = once(http, "listening");
      http.listen(0, "127.0.0.1");
      await listening;
      const address = http.address();
      if (!address || typeof address === "string") throw new Error("无法监听本地回调端口。");
      const tunnel = await this.openTunnel(`http://127.0.0.1:${address.port}`, healthPath, this.shutdown.signal);
      if (this.shutdown.signal.aborted || tunnel.signal.aborted || !this.routes.size) {
        tunnel.close();
        throw new Error("公网回调隧道已关闭。");
      }
      this.tunnel = tunnel;
      tunnel.signal.addEventListener("abort", () => {
        closeHttp();
        if (this.tunnel !== tunnel) return;
        this.tunnel = undefined;
        this.verifiedRoutes.clear();
        for (const entry of this.routes.values()) this.retire(entry, "unavailable");
      }, { once: true });
      return tunnel;
    } catch (error) {
      closeHttp();
      throw error;
    }
  }

  private async receive(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = req.url ?? "";
    const entry = this.routes.get(path) ?? this.verifiedRoutes.get(path);
    if (!entry || req.method !== "POST") { res.writeHead(404).end(); return; }
    if (!entry.sessionId) { res.writeHead(409).end(); return; }
    const signature = req.headers["x-frameanno-signature"];
    if (typeof signature !== "string" || !/^sha256=[a-f0-9]{64}$/.test(signature)) {
      res.writeHead(401).end();
      return;
    }
    if (Number(req.headers["content-length"]) > maxBodyBytes) { res.writeHead(413).end(); return; }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > maxBodyBytes) { res.writeHead(413).end(); return; }
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks, size);
    const digest = createHmac("sha256", entry.secret).update(body).digest();
    if (!timingSafeEqual(digest, Buffer.from(signature.slice(7), "hex"))) {
      res.writeHead(401).end();
      return;
    }
    const payload = JSON.parse(body.toString("utf8"));
    if (req.headers["x-frameanno-event"] !== "review.submitted" ||
        payload.session_id !== entry.sessionId || payload.review_status !== "submitted") {
      res.writeHead(400).end();
      return;
    }
    res.writeHead(204).end(() => this.retire(entry, "verified"));
  }

  private retire(entry: Entry, status: Exclude<CallbackStatus, "pending">): void {
    if (entry.status !== "pending") return;
    this.routes.delete(entry.path);
    clearTimeout(entry.timer);
    entry.status = status;
    if (status === "verified") this.verifiedRoutes.set(entry.path, entry);
    entry.events.emit("settled");
    this.forgetLater(entry);
    if (!this.routes.size && this.tunnel && !this.shutdown.signal.aborted) {
      // Keep the signed route briefly available for retries if the first 204 is lost.
      this.idleTimer = setTimeout(() => this.tunnel?.close(), 5_000).unref();
    }
  }

  private forgetLater(entry: Entry): void {
    const sessionId = entry.sessionId;
    if (!sessionId) return;
    entry.timer = setTimeout(() => {
      this.verifiedRoutes.delete(entry.path);
      if (this.sessions.get(sessionId) === entry) this.sessions.delete(sessionId);
    }, callbackLifetimeMs).unref();
  }
}
