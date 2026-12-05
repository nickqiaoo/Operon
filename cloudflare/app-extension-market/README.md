# App extension marketplace

The Plugins sidebar reads this static catalog to install MCP Apps. Settings → Extensions uses the framework marketplace separately.

From the xui worktree, build the catalog and ZIP using the Operon draw.io fork:

```sh
npm run build:app-extension-market -- /path/to/operon-drawio/operon-extension
```

Serve the contents of `dist-app-extension-market/` together. The index identifies each immutable archive by filename, size and SHA-256. Upload archives before replacing the index. The draw.io archive includes its stdio server, production dependencies, assets and licenses. The embedded editor loads from embed.diagrams.net.

For an isolated local test, serve the directory with `python3 -m http.server 39876 --bind 127.0.0.1 --directory dist-app-extension-market`, then launch Operon with `OPERON_APP_EXTENSION_MARKET_URL=http://127.0.0.1:39876`. For a test on another machine, point its Operon process at a reachable server serving the same directory. The production configuration targets the static Assets Worker in this folder.

Select **Plugins → Extensions → draw.io → Install**. Install downloads and verifies the package, then starts it: its tools and views are available right away. When the catalog has a newer build the button reads **Update**, which swaps the running package for the new one and deletes the old one. **Uninstall** stops it and deletes the local package; diagrams in the user's library are separate. An older draw.io installation under Plugins must be removed there before installing the extension with the same ID.

The manifest's optional `icon` (a package-relative PNG or SVG) is inlined into `index.json` as a data URL, so the list shows each logo before anything is downloaded.
