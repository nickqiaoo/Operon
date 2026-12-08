# Unified extension marketplace

One Worker (`operon-extension-market`) serves `https://extensions.operon.chatcode.top`:

- `/v1/extensions`: framework extensions and versioned downloads.
- `/apps/index.json`: MCP App catalog.
- `/apps/<archive>.zip`: app archives from static assets or the `operon-app-extensions` R2 bucket.

Prepare the app catalog (the app builder replaces its staging directory):

```sh
npm run build:app-extension-market -- --drawio /path/to/operon-drawio/operon-extension
npm run deploy:extension-market
```

The unified builder requires the staged app catalog and all its archives, builds Teams, and copies the app assets under `dist-extension-market/apps`. Deployment verifies app hashes, uploads large archives to R2 first, then publishes the single Worker and static assets. The old standalone app Worker configuration has been removed.

For local development, run `npx wrangler dev --config cloudflare/extension-market/wrangler.jsonc` and set `OPERON_APP_EXTENSION_MARKET_URL=http://localhost:8787/apps`. Large archives require corresponding local R2 objects.

Open Artifacts ships with Operon. Its upstream CLI version is pinned in `server/src/builtin-plugins/open-artifacts/upstream.json`.
