# Sổ Công Thức — Cloudflare Worker Recipe Importer

Dedicated, stateless Cloudflare Worker backend for extracting public recipe web pages on behalf of the **Sổ Công Thức** GitHub Pages frontend.

- **Stateless**: Stores no recipes, images, or personal user data on Cloudflare. The frontend keeps all user data locally in IndexedDB.
- **No AI keys in Worker**: Contains zero AI provider API keys (`GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`). When a page has no structured Schema.org Recipe JSON-LD, the Worker returns sanitized extracted text (`data: WebpageExtractionResult`) for the frontend's existing AI pipeline.
- **Security**: Strict `http:` / `https:` URL validation, SSRF blocking (localhost, private/reserved IPv4 & IPv6, metadata endpoints, internal hostnames, non-80/443 ports, and unsafe redirect hops), `robots.txt` compliance, request/response size caps, timeouts, `Content-Type` validation, and sliding-window rate limiting.

---

## Directory & Configuration

- **Worker directory**: `worker/`
- **Configuration file**: `worker/wrangler.toml`
- **Entry point**: `worker/src/index.ts`
- **Worker name**: `so-cong-thuc-recipe-importer`
- **Compatibility date**: `2025-11-01`

---

## Deploying via Cloudflare Workers Git Integration

1. Open **Cloudflare Dashboard** → **Workers & Pages** → **Create** → **Create Worker** (or **Import a repository** via Git).
2. Connect your GitHub repository (`soilangthang0002-afk/LuuCongThuc`).
3. Set the Worker **Name** to match `worker/wrangler.toml`:
   - **Name**: `so-cong-thuc-recipe-importer`
4. Configure **Build settings**:
   - **Production branch**: `main`
   - **Root directory**: `/worker` (or `worker`)
   - **Build command**: *(leave blank — Wrangler bundles `src/index.ts` directly; or optionally `npm run typecheck`)*
   - **Deploy command**: `npx wrangler deploy`
   - **Configuration file path**: `wrangler.toml` (resolved relative to `/worker`)
5. Optional environment variables (`[vars]` in `worker/wrangler.toml` or Cloudflare Dashboard → **Settings** → **Variables and Secrets**):
   - `ALLOWED_ORIGINS`: Comma-separated CORS origins (defaults to `https://soilangthang0002-afk.github.io,http://localhost:3000,http://localhost:5173`)
   - `RATE_LIMIT_MAX_REQUESTS`: Max requests per window per client IP (default `20`)
   - `RATE_LIMIT_WINDOW_SECONDS`: Sliding window duration in seconds (default `60`)
6. Trigger a deployment and verify:
   ```bash
   curl https://so-cong-thuc-recipe-importer.<your-subdomain>.workers.dev/health
   ```

> Note: The existing GitHub Pages workflow (`.github/workflows/deploy-pages.yml`) builds only the static frontend into `./dist` and does not need to be modified.

---

## API Endpoints

### `GET /health`

Returns `200 OK` with Worker status and capabilities:

```json
{
  "ok": true,
  "status": "healthy",
  "service": "so-cong-thuc-recipe-importer",
  "timestamp": "2026-11-27T02:40:00.000Z",
  "stateless": true,
  "aiKeysConfiguredInWorker": false,
  "capabilities": {
    "jsonLd": true,
    "html": true,
    "publicFacebookBestEffort": true,
    "ssrfProtection": true,
    "robotsCompliance": true,
    "rateLimiting": true
  }
}
```

### `POST /api/recipe/import`

Request (`Content-Type: application/json`, max `16 KB`):

```json
{
  "url": "https://example.com/recipes/pho-bo"
}
```

Response (`200 OK`):

- `data`: `WebpageExtractionResult` compatible with `src/types/import.ts` (`url`, `htmlLang`, `pageTitle`, `author`, `accessRestriction`, `restrictionReason`, `jsonLdRecipes`, `mainText`, `mainTextTruncated`, `candidateImages`, `warnings`, `extractionDiagnostics`).
- `extraction`: Normalized `RecipeExtractionResult` compatible with `src/types/ai.ts` when deterministic Schema.org JSON-LD/Microdata extraction succeeds (`single_recipe` or `multiple_recipes`), or `null` when the frontend AI pipeline should structure `data.mainText`.
- `needsAiStructuring`: `boolean`.

### Facebook Support Scope

Public Facebook post URLs are supported on a **best-effort basis only** when Meta serves readable public post content (embedded Relay story JSON, public post DOM, or non-truncated `og:description`) without authentication or anti-bot challenges. Posts requiring login, private groups, checkpoints, CAPTCHAs, or JS-only shells return `403 FACEBOOK_POST_ACCESS_RESTRICTED` with guidance to paste the recipe text manually.

---

## Local Verification

Run from inside `worker/`:

```bash
npm test
npm run typecheck
```
