# App extension marketplace

The Plugins sidebar reads this catalog to install MCP Apps. Settings → Extensions uses the framework marketplace separately.

From the xui worktree, build the catalog and ZIPs (you can pass draw.io, Open Artifacts, or both):

```sh
# Build draw.io + Open Artifacts together into dist-app-extension-market/
npm run build:app-extension-market -- --drawio /path/to/operon-drawio/operon-extension --open-artifacts

# Or build Open Artifacts alone (fetches @openartifactsai/cli or uses --open-artifacts-tgz <file>)
npm run build:app-extension-market -- --open-artifacts

# Legacy positional invocation for draw.io only still works:
npm run build:app-extension-market -- /path/to/operon-drawio/operon-extension
```

## Hosting & R2 for large archives

- Archives smaller than 24 MiB are placed in `dist-app-extension-market/` and served directly from Workers Static Assets.
- Archives 24 MiB or larger (such as `open-artifacts`, which exceeds Workers Static Assets' 25 MiB per-file limit) are placed in `dist-app-extension-market-r2/` and served transparently by the Worker via the `BUCKET` R2 binding (`operon-app-extensions`).

Upload R2 archives **before** deploying the updated `index.json`:

```sh
# First-time setup: create the R2 bucket once
npx wrangler r2 bucket create operon-app-extensions

# Upload each large archive from dist-app-extension-market-r2/
for f in dist-app-extension-market-r2/*.zip; do
  npx wrangler r2 object put "operon-app-extensions/$(basename "$f")" --file "$f" --content-type application/zip --remote
done

# Deploy Worker + static index.json / small archives
cd cloudflare/app-extension-market && npx wrangler deploy
```

## Local testing

For an isolated local test (serving both `dist-app-extension-market/` and `dist-app-extension-market-r2/` from one local URL):

```sh
node -e '
const http = require("node:http"), fs = require("node:fs"), path = require("node:path");
const dirs = ["dist-app-extension-market", "dist-app-extension-market-r2"];
http.createServer((req, res) => {
  const name = path.basename(new URL(req.url, "http://x").pathname);
  const file = dirs.map((d) => path.join(d, name)).find((p) => fs.existsSync(p));
  if (!file) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": name.endsWith(".json") ? "application/json" : "application/zip" });
  fs.createReadStream(file).pipe(res);
}).listen(39876, "127.0.0.1", () => console.log("listening on http://127.0.0.1:39876"));
'
```

Then launch Operon with `OPERON_APP_EXTENSION_MARKET_URL=http://127.0.0.1:39876`, open **Plugins → Extensions**, and click **Install**.
