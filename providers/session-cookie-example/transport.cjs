// Code hooks for the 'session-cookie-example' provider (CommonJS). Runs inside AMI
// with its full privileges — AMI only loads this after an explicit, content-hash-
// pinned approval: /accounts plugin trust session-cookie-example
// Any edit to this file (or the manifest) invalidates that approval.
//
// WHY THIS NEEDS CODE, not just a declarative apikey/oauth provider:
// Some vendors authenticate the way a logged-in browser tab does — a session
// cookie set by their own web login, not a Bearer token issued by an API. This
// example models that shape generically: the user pastes a session cookie value
// they already have (e.g. copied from their browser's dev tools after logging in
// to the vendor's site), AMI stores it as the account's credential, and every
// request to the vendor carries it as a `Cookie` header instead of `Authorization`.
//
// This is deliberately NOT built against any real vendor's actual cookie name,
// login endpoint, or session format — see the repo README's compliance disclaimer.
// It teaches the MECHANISM (custom `auth` + a `transport` that reads `ctx.accessToken`
// into a header AMI doesn't send by default), for you to adapt to your own vendor's
// actual session scheme.
//
// This vendor's request/response bodies are otherwise plain OpenAI-chat JSON, same
// as AMI's own built-in 'openai-chat' transport kind — so `prepare()`/`parse()` below
// call `ctx.builtins.openaiChatBody`/`openaiChatParse` instead of re-deriving that
// shape by hand. If your vendor's body shape ALSO differs, replace these two calls
// with your own (see custom-wire-format-example for a worked, non-OpenAI-shaped case).

// The cookie's own name is part of the VENDOR's scheme, not AMI's — a real plugin
// hardcodes whatever its vendor actually calls it. Kept as one constant so it is
// obvious where to change it.
const COOKIE_NAME = 'session';

module.exports = {
  providers: {
    'session-cookie-example': {
      auth: {
        kind: 'custom',
        inputHelp: `the session cookie VALUE from a browser login to your vendor (copy just the value, not "${COOKIE_NAME}=...")`,
        // Turns the pasted cookie into the account's stored credential. Nothing to
        // call here — unlike an OAuth code exchange or an API-key format check,
        // a session cookie's validity can only be proven by actually using it.
        async login({ input }) {
          const value = input.trim();
          if (!value || /[\s;]/.test(value)) throw new Error('paste only the cookie VALUE (no whitespace or ";")');
          return { accessToken: value };
          // No `expiresIn`: the vendor doesn't tell us the cookie's lifetime up front
          // (most browser session cookies don't), so AMI treats it as non-expiring
          // until the vendor itself says otherwise with a 401 (see below).
        },
        // Deliberately no `refresh()`. A raw session cookie generally cannot be
        // silently renewed from inside AMI — only the original browser login flow
        // can mint a new one. Omitting `refresh` means a 401 surfaces to the user
        // as "log in again" (ReloginRequired) instead of AMI retrying with the same
        // now-dead cookie. If YOUR vendor's session can be extended with a plain
        // keepalive request, add `refresh(ctx)` here to call it and return the same
        // (or a rotated) cookie value plus a fresh `expiresIn`.
      },
      transport: {
        async prepare(req, ctx) {
          const body = JSON.stringify(ctx.builtins.openaiChatBody(req));
          return {
            url: `${ctx.baseUrl.replace(/\/+$/, '')}/chat/completions`,
            // Session-based auth: the vendor reads identity from a cookie, not a
            // bearer token, so there is no `authorization` header at all here.
            headers: {
              'content-type': 'application/json',
              accept: 'text/event-stream',
              cookie: `${COOKIE_NAME}=${ctx.accessToken}`,
            },
            body,
          };
        },
        parse: (events, ctx) => ctx.builtins.openaiChatParse(events),
        // Sharpens the generic 401 message into something actionable for THIS auth
        // shape — plain Bearer-auth classification would just say "unauthorized".
        refineError(info, bodyText) {
          if (info.status === 401) {
            return { ...info, message: `Session cookie rejected or expired — log in again with /accounts login session-cookie-example --key <fresh cookie value>. (${bodyText.slice(0, 200)})` };
          }
          return info;
        },
      },
    },
  },
};
