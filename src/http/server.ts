/**
 * The HTTP server.
 *
 * Enforces two things centrally so no individual route can forget them:
 *
 * - **R35.4** a Content-Security-Policy forbidding every third-party origin.
 *   The app talks only to its own server.
 * - **R38.16** the member allow-list, checked server-side on *every* request
 *   rather than only at login.
 */

import { withRequestMemo } from "../core/request-memo.ts";
import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { SafeHtml } from "./html.ts";
import {
  Router,
  readBody,
  emptyBody,
  HttpError,
  NotFound,
  type RequestContext,
  type Response,
  type Handler,
} from "./router.ts";

export interface ServerOptions {
  router: Router;
  baseUrl: string;
  trustProxy: boolean;
  /** Runs before routing; may return a Response to short-circuit. */
  middleware?: Handler[];
  onError?: (err: unknown, ctx: RequestContext) => Response | void;
  logger?: (line: Record<string, unknown>) => void;
}

/**
 * R35.4. `connect-src 'self'` is what actually stops a third-party call;
 * `default-src 'self'` covers the rest. Inline styles are permitted because a
 * few progress bars carry a computed width, but inline *script* is not.
 */
export function contentSecurityPolicy(): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "base-uri 'self'",
    "object-src 'none'",
  ].join("; ");
}

function securityHeaders(secure: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Security-Policy": contentSecurityPolicy(),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "X-Frame-Options": "DENY",
    // R37.7 is about the event log, but the same instinct applies outward:
    // nothing about this household is offered to anyone else.
    "Permissions-Policy": "geolocation=(), camera=(), microphone=(), interest-cohort=()",
    /*
     * B117 · Every rendered page is this household's balances, and pages carried
     * no cache directive at all — so browsers applied heuristic caching to them.
     * Two consequences, one visible and one not:
     *
     * The visible one: changing the theme posts and redirects back, and the
     * browser answered the redirect out of its own cache. The new theme only
     * appeared on the next link click, which is precisely what it looked like —
     * a control that does nothing until you press something else.
     *
     * The quiet one: a rendered page holds account numbers and balances, and a
     * cached copy outlives signing out. `no-store` is the honest setting for a
     * page that is nobody's business but the household's; anything that really
     * is cacheable (the stylesheet, the icon) sets its own header and overrides
     * this one.
     */
    "Cache-Control": "no-store",
  };
  if (secure) {
    headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  }
  return headers;
}

export function createHttpServer(options: ServerOptions): Server {
  return createServer(createRequestListener(options));
}

/**
 * TLS-1 · The app as a request listener, so the same app can be served over
 * plain HTTP and, on a self-hosted box with TLS_ACME_DOMAIN, over HTTPS.
 */
export function createRequestListener(options: ServerOptions): (req: IncomingMessage, res: ServerResponse) => void {
  const { router, baseUrl, trustProxy, middleware = [], onError, logger } = options;
  const secure = baseUrl.startsWith("https://");

  return (req, res) => {
    // td-12-01 P-A · Each request gets its own memo (core/request-memo.ts).
    void withRequestMemo(() => handle(req, res)).catch((err) => {
      // Nothing below should reach here; if it does, fail closed rather than
      // leaving the socket open.
      logger?.({ level: "error", msg: "unhandled", error: String(err) });
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("Something went wrong.");
    });
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = Date.now();
    /*
     * OPS-8 · The request target is a path on this server, whatever it looks
     * like. `new URL` reads a target that starts with two slashes (or a slash
     * and a backslash) as a host: "//name/path" became the path "/path" on a
     * host called "name", so "//evil.example/signin" served /signin and
     * "//tokens" served the home page; and a target of slashes alone ("//")
     * has no host to read, so it threw here, outside the try below, and the
     * caller got a bare 500. A leading run is one slash, as every later run
     * already is, and a target that still cannot be read is a 400 through
     * the usual error page.
     */
    const target = (req.url ?? "/").replace(/^[/\\]{2,}/, "/");
    let url: URL;
    let unreadable = false;
    try {
      url = new URL(target, baseUrl);
    } catch {
      url = new URL("/", baseUrl);
      unreadable = true;
    }
    /*
     * One spelling of every path, decided here, before anything reads it.
     *
     * The router splits on "/" and drops empty segments, so "//tokens" routes
     * to /tokens. Everything that reads the pathname as a string did not: the
     * token deny-list (F30.6) compared "//tokens" against "/tokens", found no
     * match, and let a bearer token mint more tokens and invite outsiders
     * through "/.//tokens" (WHATWG resolves the dot and leaves the double
     * slash). Collapsing runs of slashes once makes every string check and the
     * router agree on which route a request is for.
     */
    if (url.pathname.includes("//")) url.pathname = url.pathname.replace(/\/{2,}/g, "/");

    const ctx: RequestContext = {
      req,
      res,
      /*
       * WEB-8 · HEAD is GET without the body (RFC 9110 §9.3.2), and every
       * route here is registered for GET only, so HEAD /healthz answered 405 —
       * and an uptime monitor that probes with HEAD (several do by default)
       * reported a healthy instance as down. Routed and judged as the GET it
       * stands for; Node leaves the body off a response to a HEAD request.
       */
      method: req.method === "HEAD" ? "GET" : req.method ?? "GET",
      url,
      params: {},
      query: url.searchParams,
      body: emptyBody(),
      locals: {},
    };

    for (const [key, value] of Object.entries(securityHeaders(secure))) {
      res.setHeader(key, value);
    }

    try {
      if (unreadable) throw new HttpError(400, "That address cannot be read.");
      let response: Response | void = undefined;

      for (const fn of middleware) {
        response = await fn(ctx);
        if (response) break;
      }

      /*
       * The body is read after the middleware, not before. It was buffered
       * first — up to 12 MB — so every anonymous POST cost that much memory
       * before anything had asked who was sending it, and a handful of
       * connections each declaring 12 MB could exhaust a small box without
       * being anybody. The middleware decides who is asking and may answer
       * first; it may also set `ctx.locals.bodyLimit` to hold a route that
       * needs only a form (a sign-in door) to a smaller cap.
       */
      if (!response && (ctx.method === "POST" || ctx.method === "PUT" || ctx.method === "DELETE")) {
        const limit = typeof ctx.locals.bodyLimit === "number" ? ctx.locals.bodyLimit : undefined;
        ctx.body = await readBody(req, limit, { routeParsesJson: ctx.locals.routeParsesJson === true });
      }

      if (!response) {
        const match = router.match(ctx.method, url.pathname);
        if (!match) {
          if (router.hasPath(url.pathname)) {
            throw new HttpError(405, "That action is not allowed here.");
          }
          throw new NotFound();
        }
        ctx.params = match.params;
        /*
         * FX · Middleware may ask for the handler to run inside a context — the
         * currency a budget screen's figures are written in — and everything the
         * handler awaits then sees it.
         */
        const around = ctx.locals.around as (<T>(run: () => T) => T) | undefined;
        const run = () => match.handler(ctx);
        response = (await (around ? around(run) : run())) ?? { status: 204 };
      }

      await send(ctx, response);
    } catch (err) {
      const handled = onError?.(err, ctx);
      if (handled) {
        send(ctx, handled);
      } else if (err instanceof HttpError) {
        send(ctx, { status: err.status, body: err.message });
      } else {
        // S7: structured logs, and never a financial value in a log line.
        logger?.({
          level: "error",
          msg: "request failed",
          method: ctx.method,
          path: redactedPath(url.pathname),
          error: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : undefined,
        });
        send(ctx, { status: 500, body: "Something went wrong on the server." });
      }
    } finally {
      logger?.({
        level: "debug",
        msg: "request",
        method: ctx.method,
        path: redactedPath(url.pathname),
        status: res.statusCode,
        ms: Date.now() - started,
      });
    }
  }
}

export function send(ctx: RequestContext, response: Response): void | Promise<void> {
  const { res } = ctx;
  // A streamed body that failed part-way has its headers out already.
  if (res.writableEnded || res.headersSent) return;

  if (response.stream) {
    res.writeHead(response.status ?? 200, {
      "Content-Type": "application/octet-stream",
      ...response.headers,
    });
    return writeStream(res, response.stream);
  }

  if (response.redirect) {
    // Fetch cannot follow a cross-document redirect usefully, so the client
    // script asks for JSON and navigates itself (see client.ts).
    // response.headers must survive a redirect: a sign-in sets its session
    // cookie on exactly this path, and dropping it silently means the user
    // bounces straight back to the sign-in screen.
    if (wantsJson(ctx)) {
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        ...response.headers,
      });
      res.end(JSON.stringify({ redirect: response.redirect }));
      return;
    }
    res.writeHead(response.status ?? 303, {
      Location: headerSafeLocation(response.redirect),
      ...response.headers,
    });
    res.end();
    return;
  }

  if (response.json !== undefined) {
    res.writeHead(response.status ?? 200, {
      "Content-Type": "application/json; charset=utf-8",
      ...response.headers,
    });
    res.end(JSON.stringify(response.json));
    return;
  }

  const body = response.body ?? "";
  const text = body instanceof SafeHtml ? body.value : body;
  const isHtml =
    typeof text === "string" && (text.startsWith("<!doctype") || text.startsWith("<"));

  res.writeHead(response.status ?? 200, {
    "Content-Type": isHtml ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
    ...response.headers,
  });
  res.end(text);
}

/**
 * td-12-01 P-D · Writes each piece, waiting for "drain" whenever the socket's
 * buffer is full, so a slow client holds back the producer instead of the whole
 * body piling up in memory. Other requests are served between pieces. A client
 * that goes away ends the loop; the headers are already sent by then, so a
 * fault part-way can only cut the response short, which is what it does.
 */
async function writeStream(res: ServerResponse, chunks: Iterable<string>): Promise<void> {
  try {
    for (const chunk of chunks) {
      if (res.destroyed) return;
      if (!res.write(chunk)) {
        await new Promise<void>((resume) => {
          const done = () => { res.off("drain", done); res.off("close", done); resume(); };
          res.on("drain", done);
          res.on("close", done);
        });
      }
    }
    res.end();
  } catch (err) {
    res.destroy(err instanceof Error ? err : new Error(String(err)));
    throw err;
  }
}

/**
 * WEB-2 · A Location header is ASCII. A same-site path handed back from a form
 * (`return_to`, `next`) may say /€, and Node throws ERR_INVALID_CHAR on it —
 * after the work is done, and dropping any Set-Cookie beside it. Anything
 * outside printable ASCII is percent-encoded, as a browser would have sent it;
 * an existing %XX escape is left alone. A lone surrogate has no UTF-8 spelling
 * and becomes U+FFFD's.
 */
export function headerSafeLocation(location: string): string {
  return location.replace(/[^\x21-\x7e]/gu, (c) => {
    try {
      return encodeURIComponent(c);
    } catch {
      return "%EF%BF%BD";
    }
  });
}

/**
 * A path as it may be written down: in a log line, or in request_failures,
 * which the Health page shows. A password link (src/auth/setup-links.ts) is
 * the one route whose path is itself a credential, and a log is exactly the
 * kind of copy its "shown once" rule is about. Everything else is unchanged.
 */
export function redactedPath(path: string): string {
  return path.replace(/^\/auth\/setup\/[^/]+/, "/auth/setup/…");
}

export function wantsJson(ctx: RequestContext): boolean {
  return (ctx.req.headers.accept ?? "").includes("application/json");
}

/**
 * The address a request came from, for rate limiting and the sign-in record.
 *
 * Behind a proxy (`TRUST_PROXY`) the socket is the proxy, so the address is
 * read from X-Forwarded-For — and only its right-most entry. Each proxy
 * *appends* the address it received the connection from; everything to the
 * left of that is whatever the client chose to send. This read the left-most
 * entry, so `X-Forwarded-For: 203.0.113.<n>` with a fresh <n> on every
 * request made every sign-in attempt look like a new address: the per-address
 * limit of 10 a minute never tripped, however many were sent.
 *
 * Right-most assumes exactly one trusted hop (Fly's proxy, or one tunnel) in
 * front of the app, which is the deployment docs/operations.md describes. A
 * second proxy would make every request look like it came from the first.
 */
export function clientIp(ctx: RequestContext, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = ctx.req.headers["x-forwarded-for"];
    const joined = Array.isArray(forwarded) ? forwarded.join(",") : forwarded;
    const last = joined?.split(",").map((s) => s.trim()).filter(Boolean).at(-1);
    if (last) return last;
  }
  return ctx.req.socket.remoteAddress ?? "unknown";
}
