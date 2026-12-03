package main

import (
	"bytes"
	"encoding/base64"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"
)

const (
	delegationSourceHeader      = "x-operon-delegation-source"
	delegationPublicKeyHeader   = "x-operon-delegation-public-key"
	delegationSourceLabelHeader = "x-operon-delegation-source-label"
)

// What one machine may call on another with its node token: the target's whole
// API — files, git, terminal included — except the settings that decide who may
// reach it (paired devices, its Broker connection, its receive switch), the relay
// on to a third machine, and Broker's own webhook deliveries
// (shared/delegations.ts nodeDelegationRoute). The target also refuses everything
// while its "Run agents for other machines" switch is off.
var nodeDeniedPath = regexp.MustCompile(`^(e2ee|saas|remote|delegations/local|integrations/events)(/|$)`)

func nodeDelegationRoute(method, path string) bool {
	switch method {
	case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
	default:
		return false
	}
	lower := strings.ToLower(path)
	if lower == "" || strings.HasPrefix(lower, "/") || strings.Contains(lower, "//") || strings.Contains(lower, `\`) {
		return false
	}
	for _, segment := range strings.Split(lower, "/") {
		if segment == "." || segment == ".." {
			return false
		}
	}
	return !nodeDeniedPath.MatchString(lower)
}

// streamKeepaliveInterval bounds how long a tunneled stream may sit byte-idle
// before the broker injects an SSE comment. Idle response connections get
// closed by intermediaries (reverse proxies, CDNs, carrier NAT) — commonly at
// 30–60s — which surfaces to the browser as a failed fetch ("Load failed").
// A long agent turn (e.g. a slow tool run mid-stream) is exactly such a gap.
const streamKeepaliveInterval = 15 * time.Second

// sseKeepalive is a comment line: valid SSE the stream parser ignores, so it
// keeps the connection warm without perturbing the UI-message stream.
var sseKeepalive = []byte(": keepalive\n\n")

// handleProxy is THE catch-all that makes the transparent tunnel work: it forwards
// ANY /u/<uid>/n/<nid>/api/<rest...> request to the addressed agent and streams the
// response back. It is path-agnostic — adding endpoints to the app changes nothing
// here.
func (s *Server) handleProxy(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	nid := r.PathValue("nid")
	rest := r.PathValue("rest")

	// WebSocket upgrades (e.g. /api/terminal/ws) take the raw-WS tunnel, which auths
	// via the Sec-WebSocket-Protocol subprotocol instead of the Authorization header.
	if isWebSocketUpgrade(r) {
		s.handleWSProxy(w, r, uid, nid, rest)
		return
	}

	// Multi-tenant gate: the caller must present a valid access token whose user ==
	// the path user. This is the isolation boundary — without it one user could
	// address another user's node (fs/git/agent-grade power). Preflight OPTIONS is
	// short-circuited by withCORS before reaching here.
	var source NodeRow
	if claims, err := s.requireAccess(r); err == nil {
		if claims.Subject != uid {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
			return
		}
	} else {
		claims, err := s.requireNode(r)
		if err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		if claims.Subject != uid || claims.NodeID == nid || !nodeDelegationRoute(r.Method, rest) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
			return
		}
		from, fromActive := s.delegationNode(uid, claims.NodeID)
		to, toActive := s.delegationNode(uid, nid)
		if !fromActive || !toActive {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
			return
		}
		if from.DelegationPublicKey == "" || to.DelegationPublicKey == "" {
			writeBrokerError(w, http.StatusConflict, "delegation_key_missing", "The machines must connect to Remote with a version of Operon that supports delegations.")
			return
		}
		source = from
	}
	if s.lifecycle.IsDraining() {
		writeServerDraining(w)
		return
	}

	conn, ok := s.reg.Get(uid, nid)
	if !ok {
		writeNodeOffline(w)
		return
	}

	path := "/api/" + rest
	query := ""
	if r.URL.RawQuery != "" {
		query = "?" + r.URL.RawQuery
	}

	frame := &Frame{ID: conn.nextID(), Method: r.Method, Path: path, Query: query}
	pulled, err := splitRequestBody(w, r, frame)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_request_body"})
		return
	}
	headers := sanitizeReqHeaders(r.Header)
	if source.ID != "" {
		headers[delegationSourceHeader] = []string{source.ID}
		headers[delegationPublicKeyHeader] = []string{source.DelegationPublicKey}
		if source.Label != "" && len(source.Label) <= 256 {
			headers[delegationSourceLabelHeader] = []string{base64.StdEncoding.EncodeToString([]byte(source.Label))}
		}
	}

	frame.Headers = headers
	st := conn.openRequest(frame, pulled)
	serveStream(w, r, conn, st)
}

const (
	// maxInlineBody is the largest request body carried in the `req` frame itself.
	// Anything bigger is fetched by the node over its own request, so the control
	// channel only ever carries small frames.
	maxInlineBody = 64 << 10
	// maxRequestBody is the largest body the tunnel carries: a chat turn's input with
	// its attachments (images up to 10MB each, base64 and encrypted).
	maxRequestBody = 32 << 20
)

// bodyPullTimeout is how long a node may take to come for a request body.
var bodyPullTimeout = 60 * time.Second

// splitRequestBody puts a small body into the frame, or returns the body for the node
// to pull. A body known to be large is not read here at all.
func splitRequestBody(w http.ResponseWriter, r *http.Request, f *Frame) (*pulledBody, error) {
	if r.Body == nil || r.Body == http.NoBody {
		return nil, nil
	}
	src := http.MaxBytesReader(w, r.Body, maxRequestBody)
	var head []byte
	if r.ContentLength >= 0 && r.ContentLength <= maxInlineBody || r.ContentLength < 0 {
		var err error
		head, err = io.ReadAll(io.LimitReader(src, maxInlineBody+1))
		if err != nil {
			return nil, err
		}
		if len(head) <= maxInlineBody {
			if len(head) > 0 {
				f.Body, f.Enc = encodeBytes(head)
			}
			return nil, nil
		}
	}
	rc := http.NewResponseController(w)
	// The node may answer (a refusal, say) before it read the whole body. Without
	// this, net/http would drain the rest of the upload out from under the copy.
	_ = rc.EnableFullDuplex()
	// net/http cannot reuse a full-duplex connection whose body went partly unread (it
	// panics reading the next request), and the node may well leave some.
	w.Header().Set("Connection", "close")
	body := newPulledBody(io.MultiReader(bytes.NewReader(head), src), r.ContentLength)
	body.onAbort(func() { _ = rc.SetReadDeadline(time.Now()) })
	return body, nil
}

// serveStream copies one stream's response to the browser until either side ends it.
// It is the only goroutine that ever waits for this browser.
func serveStream(w http.ResponseWriter, r *http.Request, conn *AgentConn, st *stream) {
	reason := "client_disconnected"
	defer func() { conn.finish(st, reason) }()
	if st.body != nil {
		defer st.body.release()
	}
	out := newBrowserWriter(w)
	defer out.clear()

	headWritten := false
	// Keepalives go into SSE responses only, where a comment line is a safe no-op.
	// JSON/binary responses must not have stray bytes spliced in.
	isEventStream := false
	keepalive := time.NewTicker(streamKeepaliveInterval)
	defer keepalive.Stop()
	var pullTimer <-chan time.Time
	if st.body != nil {
		t := time.NewTimer(bodyPullTimeout)
		defer t.Stop()
		pullTimer = t.C
	}

	// truncate cuts the response off so the browser sees a failed request, never a
	// clean end to part of a body.
	truncate := func(why string) {
		reason = why
		panic(http.ErrAbortHandler)
	}
	// drain writes everything queued; done means the response is complete.
	drain := func() (done bool) {
		wrote := false
		for {
			ev, ok := st.next()
			if !ok {
				break
			}
			switch ev.kind {
			case evHead:
				if headWritten {
					continue
				}
				writeHead(w, ev.frame)
				headWritten, wrote = true, true
				firstByteSeconds.Observe(time.Since(st.opened).Seconds())
				isEventStream = strings.Contains(
					strings.ToLower(headerValue(ev.frame.Headers, "Content-Type")),
					"text/event-stream",
				)
			case evChunk:
				if !headWritten {
					w.WriteHeader(http.StatusOK)
					headWritten = true
				}
				if err := out.write(ev.data); err != nil {
					truncate(writeFailure(err))
				}
				wrote = true
				st.consumed(len(ev.data))
			case evEnd:
				if !headWritten {
					w.WriteHeader(http.StatusOK)
				}
				_ = out.flush()
				return true
			case evError:
				if headWritten {
					truncate("node_error")
				}
				status := ev.frame.Status
				if status == 0 {
					status = http.StatusBadGateway
				}
				writeBrokerError(w, status, firstNonEmpty(ev.frame.Code, "node_error"), ev.frame.Message)
				return true
			}
		}
		// One flush per burst: enough for live text, without a syscall per token.
		if wrote {
			if err := out.flush(); err != nil {
				truncate(writeFailure(err))
			}
		}
		return false
	}

	for {
		select {
		case <-st.notify:
			if drain() {
				return
			}
		case <-keepalive.C:
			if headWritten && isEventStream {
				err := out.write(sseKeepalive)
				if err == nil {
					err = out.flush()
				}
				if err != nil {
					truncate(writeFailure(err))
				}
			}
		case <-pullTimer:
			pullTimer = nil
			if !st.body.isTaken() && !headWritten {
				reason = "body_not_pulled"
				writeBrokerError(w, http.StatusGatewayTimeout, "node_timeout", "The machine did not pick up the request in time.")
				return
			}
		case <-st.ctx.Done():
			// The tunnel died under us. What already arrived is still delivered — the
			// response may well be complete. The node's local turn is unaffected; a
			// chat client re-attaches at GET …/api/ai/chat/stream/{chatId}.
			if drain() {
				return
			}
			if !headWritten {
				writeNodeOffline(w)
				return
			}
			truncate("tunnel_lost")
		case <-r.Context().Done():
			// Browser gone. That only ends its subscription: the chat turn keeps
			// running on the node.
			return
		}
	}
}

func (s *Server) delegationNode(uid, nid string) (NodeRow, bool) {
	node, found, err := s.store.GetNode(nid)
	return node, err == nil && found && node.UserID == uid && node.RevokedAt == 0
}

// headerValue does a case-insensitive lookup (tunneled headers may be normalized to
// any case) and returns the first value.
func headerValue(h map[string][]string, key string) string {
	for k, vals := range h {
		if strings.EqualFold(k, key) && len(vals) > 0 {
			return vals[0]
		}
	}
	return ""
}

// writeHead copies the agent's response head to the browser response, dropping
// headers the broker manages or that don't survive proxying.
func writeHead(w http.ResponseWriter, f *Frame) {
	for k, vals := range f.Headers {
		if isHopByHop(k) ||
			strings.EqualFold(k, "content-length") ||
			strings.HasPrefix(strings.ToLower(k), "access-control-") {
			continue
		}
		for _, v := range vals {
			w.Header().Add(k, v)
		}
	}
	status := f.Status
	if status == 0 {
		status = http.StatusOK
	}
	w.WriteHeader(status)
}

// sanitizeReqHeaders strips hop-by-hop headers, the inbound Host, and Content-Length
// (the agent's fetch sets its own) before forwarding to localhost. Phase 2 also
// strips the broker session credential here.
func sanitizeReqHeaders(h http.Header) map[string][]string {
	out := make(map[string][]string, len(h))
	for k, vals := range h {
		lk := strings.ToLower(k)
		// Strip the broker session credential — the local backend trusts localhost
		// and must never receive the browser's broker token. Also strip the
		// headers only the webhook path sets (x-operon-origin and friends), so a
		// browser cannot forge an inbound Linear/GitHub event.
		if isHopByHop(lk) || lk == "host" || lk == "content-length" || lk == "authorization" ||
			lk == delegationSourceHeader || lk == delegationPublicKeyHeader || lk == delegationSourceLabelHeader ||
			lk == "x-operon-delegation-tunnel" || isBrokerOnlyHeader(lk) {
			continue
		}
		cp := make([]string, len(vals))
		copy(cp, vals)
		out[lk] = cp
	}
	return out
}

func isHopByHop(k string) bool {
	switch strings.ToLower(k) {
	case "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
		"te", "trailer", "transfer-encoding", "upgrade":
		return true
	}
	return false
}
