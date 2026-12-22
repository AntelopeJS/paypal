import {
  type IncomingMessage,
  type Server,
  type ServerResponse,
  createServer,
} from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

import { type JsonObject, type JsonValue, ParseObject } from "./json";
import { SimError } from "./state";

export interface SimRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  body: JsonObject;
}

export interface Reply {
  status: number;
  /** Rendered when it is sent, so a replay shows the resource as it is then. */
  body?: () => JsonValue;
}

export interface Route {
  method: string;
  pattern: RegExp;
  handler: (request: SimRequest, params: string[]) => Reply;
  /** How long a `PayPal-Request-Id` is kept for this call. */
  keepsKeysForMs?: number;
}

export interface RecordedCall extends SimRequest {
  requestId?: string;
  status: number;
  isReplay: boolean;
}

/**
 * `drop` breaks the connection before the call is read, and `lose` once it has
 * been carried out. `stall` sends the headers and a body that never ends.
 */
type FaultKind =
  | { kind: "drop" }
  | { kind: "lose" }
  | { kind: "slow"; ms: number }
  | { kind: "stall" }
  | { kind: "status"; status: number; body?: JsonValue };

/** What goes wrong with the next call, or with the next one whose path matches `on`. */
export type Fault = FaultKind & { on?: RegExp };

export interface SimCredentials {
  clientId: string;
  clientSecret: string;
}

interface KeptReply {
  reply: Reply;
  until: number;
}

const OK = 200;
const UNAUTHORIZED = 401;
const NOT_FOUND = 404;
const TOKEN_LIFETIME_S = 31_668;
const TOKEN_PATH = "/v1/oauth2/token";

function isTcpAddress(
  address: ReturnType<Server["address"]>,
): address is AddressInfo {
  return typeof address === "object" && address !== null;
}

async function readText(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    if (Buffer.isBuffer(chunk)) chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function bodyOf(text: string, type: string | undefined): JsonObject {
  if (!type?.includes("json")) return {};
  return text.startsWith("[")
    ? ParseObject(`{"patches":${text}}`)
    : ParseObject(text);
}

/**
 * What every PayPal endpoint shares: the access token, the replies kept by
 * `PayPal-Request-Id`, the log of calls and connections, and injected faults.
 */
export class SimServer {
  readonly calls: RecordedCall[] = [];
  /** How many TCP connections clients have opened. */
  connections = 0;
  /** How long every answer takes, for a network at some distance. */
  latencyMs = 0;
  private readonly faults: Fault[] = [];
  private readonly kept = new Map<string, KeptReply>();
  private readonly accessTokens = new Set<string>();
  private issued = 0;
  private server: Server | undefined;

  constructor(
    private readonly credentials: SimCredentials,
    private readonly routes: Route[],
  ) {}

  async start(): Promise<string> {
    const server = createServer((request, response) => {
      void this.dispatch(request, response);
    });
    server.on("connection", () => {
      this.connections += 1;
    });
    this.server = server;
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!isTcpAddress(address)) {
      throw new Error("The stand-in is not listening on a TCP port");
    }
    return `http://127.0.0.1:${address.port}`;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  injectFault(fault: Fault, times = 1): void {
    for (let index = 0; index < times; index += 1) this.faults.push(fault);
  }

  clearFaults(): void {
    this.faults.length = 0;
  }

  /** Makes PayPal refuse every access token it has issued. */
  revokeTokens(): void {
    this.accessTokens.clear();
  }

  private nextFault(url: string): Fault | undefined {
    const index = this.faults.findIndex(({ on }) => !on || on.test(url));
    return index === -1 ? undefined : this.faults.splice(index, 1)[0];
  }

  private async dispatch(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const fault = this.nextFault(request.url ?? "/");
    if (fault?.kind === "drop") {
      request.socket.destroy();
      return;
    }
    const text = await readText(request);
    const wait = fault?.kind === "slow" ? fault.ms : this.latencyMs;
    if (wait > 0) await delay(wait, undefined, { ref: false });
    const reply =
      fault?.kind === "status"
        ? { status: fault.status, body: () => fault.body ?? {} }
        : this.answer(request, text);
    if (fault?.kind === "lose") {
      request.socket.destroy();
      return;
    }
    response.statusCode = reply.status;
    if (!reply.body) {
      response.end();
      return;
    }
    response.setHeader("Content-Type", "application/json");
    if (fault?.kind === "stall") {
      response.write("{");
      return;
    }
    response.end(JSON.stringify(reply.body()));
  }

  private issueToken(request: IncomingMessage): Reply {
    const { clientId, clientSecret } = this.credentials;
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
    if (request.headers.authorization !== `Basic ${basic}`) {
      const body = { error: "invalid_client" };
      return { status: UNAUTHORIZED, body: () => body };
    }
    this.issued += 1;
    const accessToken = `stand-in-${this.issued}`;
    this.accessTokens.add(`Bearer ${accessToken}`);
    const body = {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: TOKEN_LIFETIME_S,
    };
    return { status: OK, body: () => body };
  }

  private answer(request: IncomingMessage, text: string): Reply {
    const url = new URL(request.url ?? "/", "http://stand-in");
    const call: SimRequest = {
      method: request.method ?? "GET",
      path: url.pathname,
      query: url.searchParams,
      body: bodyOf(text, request.headers["content-type"]),
    };
    const header = request.headers["paypal-request-id"];
    const requestId = Array.isArray(header) ? header[0] : header;
    if (call.path === TOKEN_PATH) {
      return this.record(call, requestId, this.issueToken(request), false);
    }
    const isKnown = this.accessTokens.has(request.headers.authorization ?? "");
    if (!isKnown) {
      const body = { error: "invalid_token" };
      const reply = { status: UNAUTHORIZED, body: () => body };
      return this.record(call, requestId, reply, false);
    }
    return this.route(call, requestId);
  }

  private route(call: SimRequest, requestId: string | undefined): Reply {
    for (const route of this.routes) {
      const match = route.pattern.exec(call.path);
      if (route.method !== call.method || !match) continue;
      const key = `${route.pattern.source} ${requestId}`;
      const kept = this.kept.get(key);
      if (requestId && kept && kept.until > Date.now()) {
        const replay = { ...kept.reply, status: OK };
        return this.record(call, requestId, replay, true);
      }
      const reply = this.handle(route, call, match.slice(1));
      const isKept = requestId && route.keepsKeysForMs && reply.status < 300;
      if (isKept) {
        const until = Date.now() + (route.keepsKeysForMs ?? 0);
        this.kept.set(key, { reply, until });
      }
      return this.record(call, requestId, reply, false);
    }
    return this.record(call, requestId, { status: NOT_FOUND }, false);
  }

  private handle(route: Route, call: SimRequest, params: string[]): Reply {
    try {
      return route.handler(call, params);
    } catch (error) {
      if (!(error instanceof SimError)) throw error;
      return { status: error.status, body: () => error.body };
    }
  }

  private record(
    call: SimRequest,
    requestId: string | undefined,
    reply: Reply,
    isReplay: boolean,
  ): Reply {
    const recorded = { ...call, status: reply.status, isReplay };
    this.calls.push(requestId ? { ...recorded, requestId } : recorded);
    return reply;
  }
}
