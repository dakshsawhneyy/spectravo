// A tiny fake Discord/ntfy endpoint for tests, over real HTTP: records every request and can be told
// to misbehave. Not shipped.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type AlertBehavior = "ok" | { status: number } | "drop" | "hang";

export class FakeAlertEndpoint {
  server!: Server;
  url = "";
  /** The secret-looking part of the path, like a real Discord webhook token. Tests check it never leaks. */
  readonly secretToken = "SECRETwebhookTOKENdoNOTleak0123456789";
  behavior: AlertBehavior = "ok";
  received: Array<{ path: string; headers: Record<string, string | string[] | undefined>; body: unknown }> = [];
  private sockets = new Set<import("node:net").Socket>();

  /** What to put in DISCORD_WEBHOOK_URL. */
  get webhookUrl() {
    return `${this.url}/api/webhooks/123456789/${this.secretToken}`;
  }

  async start(port = 0): Promise<void> {
    this.server = createServer((req, res) => void this.onRequest(req, res));
    this.server.on("connection", (s) => {
      this.sockets.add(s);
      s.on("close", () => this.sockets.delete(s));
    });
    await new Promise<void>((r) => this.server.listen(port, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await new Promise((r) => this.server.close(r));
  }

  private async onRequest(req: IncomingMessage, res: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    let body: unknown = raw;
    try {
      body = JSON.parse(raw);
    } catch {
      /* keep raw */
    }
    const b = this.behavior;
    if (b === "drop") return void req.socket.destroy();
    if (b === "hang") return; // never answer (and do not record: it "never arrived")
    this.received.push({ path: req.url ?? "", headers: req.headers, body });
    if (b === "ok") {
      res.writeHead(204);
      return void res.end();
    }
    res.writeHead(b.status, { "content-type": "application/json" });
    res.end(JSON.stringify({ message: "nope" }));
  }
}
