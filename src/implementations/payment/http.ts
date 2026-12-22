import {
  type Guard,
  IsCount,
  IsText,
  ListOf,
  ObjectWith,
  Optional,
  ParseAs,
} from "./guards";
import { IsLinks, type PayPalLink } from "./resources";

type HttpMethod = "DELETE" | "GET" | "PATCH" | "POST";

export interface PayPalRequest {
  method: HttpMethod;
  path: string;
  body?: unknown;
  /** Sent as `PayPal-Request-Id`; see {@link RequestId}. */
  requestId?: string;
}

export interface ClientSettings {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  /** How long one HTTP exchange may take, its body included. */
  timeoutMs: number;
}

interface PayPalErrorBody {
  name?: string;
  error?: string;
  debug_id?: string;
  details?: { issue?: string }[];
  links?: PayPalLink[];
}

interface TokenAnswer {
  access_token: string;
  expires_in: number;
}

interface AccessToken {
  value: string;
  expiresAt: number;
}

const UNAUTHORIZED = 401;
const TOKEN_PATH = "/v1/oauth2/token";
const TOKEN_MARGIN_MS = 60_000;
const SECOND_MS = 1000;

const IsErrorBody = ObjectWith<PayPalErrorBody>({
  name: Optional(IsText),
  error: Optional(IsText),
  debug_id: Optional(IsText),
  details: Optional(
    ListOf(ObjectWith<{ issue?: string }>({ issue: Optional(IsText) })),
  ),
  links: Optional(IsLinks),
});

const IsTokenAnswer = ObjectWith<TokenAnswer>({
  access_token: IsText,
  expires_in: IsCount,
});

function describe(status: number, body: PayPalErrorBody): string {
  const name = body.name ?? body.error;
  const issues = (body.details ?? []).flatMap(({ issue }) => issue ?? []);
  return [
    `PayPal answered ${status}${name ? ` ${name}` : ""}`,
    issues.length > 0 ? `: ${issues.join(", ")}` : "",
    body.debug_id ? ` (debug_id ${body.debug_id})` : "",
  ].join("");
}

/** PayPal answered, and the answer was not a usable success. */
export class PayPalApiError extends Error {
  readonly errorName?: string;
  readonly issues: string[];
  readonly links: PayPalLink[];

  constructor(
    readonly status: number,
    body: PayPalErrorBody,
  ) {
    super(describe(status, body));
    this.name = "PayPalApiError";
    this.errorName = body.name ?? body.error;
    this.issues = (body.details ?? []).flatMap(({ issue }) => issue ?? []);
    this.links = body.links ?? [];
  }
}

/** PayPal could not be reached, or did not answer in time. */
export class PayPalTransportError extends Error {
  constructor(cause: unknown) {
    super(
      `PayPal could not be reached: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    this.name = "PayPalTransportError";
  }
}

function errorOf(status: number, text: string): PayPalApiError {
  return new PayPalApiError(status, ParseAs(text, IsErrorBody) ?? {});
}

/**
 * The one place this module talks HTTP to PayPal's API.
 *
 * It never retries a call PayPal may have acted on: a caller retries with the
 * same idempotency key instead. Only a 401, which PayPal answers before acting,
 * is sent again, once, with a new access token.
 */
export class PayPalClient {
  private token: AccessToken | undefined;
  private tokenRequest: Promise<AccessToken> | undefined;

  constructor(private readonly settings: ClientSettings) {}

  get baseUrl(): string {
    return this.settings.baseUrl;
  }

  private async exchange(
    path: string,
    init: RequestInit,
  ): Promise<{ status: number; text: string }> {
    try {
      const response = await fetch(new URL(path, this.settings.baseUrl), {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(this.settings.timeoutMs),
      });
      return { status: response.status, text: await response.text() };
    } catch (cause) {
      throw new PayPalTransportError(cause);
    }
  }

  private async requestToken(): Promise<AccessToken> {
    const { clientId, clientSecret } = this.settings;
    const credentials = Buffer.from(`${clientId}:${clientSecret}`);
    const { status, text } = await this.exchange(TOKEN_PATH, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Basic ${credentials.toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
    const answer = ParseAs(text, IsTokenAnswer);
    if (status >= 300 || !answer) throw errorOf(status, text);
    return {
      value: answer.access_token,
      expiresAt: Date.now() + answer.expires_in * SECOND_MS - TOKEN_MARGIN_MS,
    };
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now()) {
      return this.token.value;
    }
    this.tokenRequest ??= this.requestToken().finally(() => {
      this.tokenRequest = undefined;
    });
    this.token = await this.tokenRequest;
    return this.token.value;
  }

  private async attempt(request: PayPalRequest) {
    const token = await this.accessToken();
    const headers = new Headers({
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      Prefer: "return=representation",
    });
    const init: RequestInit = { method: request.method, headers };
    if (request.body !== undefined) {
      headers.set("Content-Type", "application/json");
      init.body = JSON.stringify(request.body);
    }
    if (request.requestId) headers.set("PayPal-Request-Id", request.requestId);
    const answer = await this.exchange(request.path, init);
    if (answer.status === UNAUTHORIZED && this.token?.value === token) {
      this.token = undefined;
    }
    return answer;
  }

  private async answer(request: PayPalRequest) {
    let answer = await this.attempt(request);
    if (answer.status === UNAUTHORIZED) answer = await this.attempt(request);
    if (answer.status >= 300) throw errorOf(answer.status, answer.text);
    return answer;
  }

  /** Sends `request` and reads the answer as `T`; refuses a success that is not a `T`. */
  async send<T>(request: PayPalRequest, isAnswer: Guard<T>): Promise<T> {
    const { status, text } = await this.answer(request);
    const body = ParseAs(text, isAnswer);
    if (!body) {
      throw new PayPalApiError(status, { name: "UNEXPECTED_RESPONSE" });
    }
    return body;
  }

  /** Sends `request` for its effect only: any 2xx is a success, whatever its body. */
  async execute(request: PayPalRequest): Promise<void> {
    await this.answer(request);
  }
}
