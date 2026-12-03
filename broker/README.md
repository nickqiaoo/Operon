# operon-broker

Cloud relay between the web client and on-machine agents. A **transparent reverse
proxy**: one catch-all forwards any `/api/*` request over a per-node tunnel; it never
runs app logic. The protocol is `docs/remote-tunnel/protocol.md`.

```
browser ──HTTPS──► broker ◄──SSE down · POSTs up──► agent ──► 127.0.0.1/api
```

## Run

```bash
go mod tidy                                  # first time: fetch deps
go build -o operon-broker .
LISTEN_ADDR=:8080 DATABASE_URL=postgres://operon:dev@127.0.0.1:5433/operon?sslmode=disable ./operon-broker
```

| Env | Default | Meaning |
|---|---|---|
| `LISTEN_ADDR` | `:8080` | HTTP listen address |
| `DATABASE_URL` | local dev DSN | Postgres identity store |
| `PUBLIC_URL` | `http://127.0.0.1:8080` | public base URL for OAuth callbacks |
| `REDIS_URL` / `INSTANCE_ADDR` | unset | enable multi-instance routing directory |
| `ADMIN_TOKEN` | unset | enables protected `/admin/*` lifecycle endpoints |
| `INTEGRATION_KEK` | unset | 32-byte key (hex/base64) encrypting third-party tokens at rest; required for the Linear integration |
| `LINEAR_CLIENT_ID` / `LINEAR_CLIENT_SECRET` | unset | operon's Linear OAuth App (agent, `actor=app`) |
| `LINEAR_WEBHOOK_SECRET` | unset | verifies `POST /webhooks/linear` |
| `GITHUB_APP_ID` / `GITHUB_APP_SLUG` | unset | operon's GitHub App |
| `GITHUB_APP_PRIVATE_KEY` (or `_PATH`) | unset | the App's private key; only ever lives here |
| `GITHUB_WEBHOOK_SECRET` | unset | verifies `POST /webhooks/github` |
| `WEBHOOK_QUEUE_TTL` | `30m` | how long a webhook waits for an offline node |

## Routes

| Method · Path | Purpose |
|---|---|
| `GET /health` | liveness |
| `GET /ready` | readiness; 503 while draining or when dependencies fail |
| `GET /admin/status` | lifecycle status (requires `ADMIN_TOKEN`) |
| `POST /admin/drain` | stop accepting new node/proxy work and drain current work |
| `POST /admin/undrain` | return a drained live instance to accepting state |
| `GET /agent/down` | agent SSE downlink (welcome → broker→node frames) |
| `POST /agent/up?connId=` | agent uplink (node→broker frames, in per-stream parcels) |
| `GET /agent/body?connId=&id=` | a request body too large for a downlink frame, pulled once by the agent |
| `ANY /u/{uid}/n/{nid}/api/{rest...}` | transparent proxy to that node's local backend |
| `GET /integrations/status` | Linear/GitHub install + link state for the signed-in user |
| `PUT /integrations/routes` | desktop claims the sticky rows it owns (issue it published, PR it opened) → node |
| `GET /integrations/linear/{install,link}` → `GET /integrations/linear/callback` | install the agent (admin, once per workspace) / link a member's identity |
| `POST /integrations/linear/graphql` | Linear GraphQL as the workspace agent (token never leaves the broker) |
| `GET /integrations/github/{install,link}` · `POST /integrations/github/installations/{id}/token` | install the App / mint a repo-scoped installation token |
| `POST /webhooks/{linear,github}` | signed platform events → routed to the owner's node as a req frame |

## Files

| File | Role |
|---|---|
| `frames.go` | wire frame struct + body enc/dec |
| `registry.go` | `Map<userId, Map<nodeId, conn>>` |
| `stream.go` | one request or WebSocket: queue, sequence, flow-control window, pulled body |
| `agent_conn.go` | per-agent downlink writer, stream table, liveness |
| `agent_http.go` | `/agent/down`, `/agent/up`, `/agent/body` |
| `browser_writer.go` | writes to the browser with a per-write deadline |
| `ws_proxy.go` | browser WebSocket ↔ stream |
| `http_proxy.go` | the catch-all HTTP↔frame bridge |
| `nodes.go` | node listing |
| `main.go` | wiring + CORS |
