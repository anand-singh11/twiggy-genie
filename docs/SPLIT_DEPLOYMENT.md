# Vercel frontend + Render backend

## Render backend

1. Create a Render Web Service from this repository using `render.yaml`, or choose Docker and `./Dockerfile`.
2. Set `DATABASE_URL` to the pooled PostgreSQL URL.
3. Set `APP_URL` to the eventual Vercel frontend URL, for example `https://twiggy-genie.vercel.app`.
4. Set one or more LLM provider keys.
5. Deploy and migrate the database once:
   - `npm run db:setup -- --reset` (run locally against the production `DATABASE_URL`, or as a controlled Render job)

The Render service serves the complete Next.js app and may be accessed directly, but normal browser traffic should go through Vercel.

## Vercel frontend

1. Import the same repository.
2. Set `BACKEND_URL` to the Render service URL, without a trailing slash.
3. Deploy. `next.config.ts` proxies `/api/*` and `/mcp*` to Render.
4. Set `APP_URL` on the Render service to the Vercel URL. The Vercel deployment does not need `DATABASE_URL`.

Browser API requests remain same-origin to Vercel, so session cookies are set for the Vercel frontend domain and forwarded to Render through the proxy.

## Verification

- Frontend: open the Vercel URL and create/login to an account.
- API: `curl https://VERCEL_URL/api/auth/me`
- MCP: `curl https://VERCEL_URL/mcp`
- Backend: `curl https://RENDER_URL`

The frontend and backend must use HTTPS in production. Do not set `BACKEND_URL` in local `.env`; leaving it unset keeps Next.js routes local.
