package main

import (
	"context"
	"log/slog"
	"net/http"
	"strings"

	"github.com/coder/websocket"
)

// bearerSubprotocolPrefix carries the access token through the WS handshake. The
// browser WebSocket API cannot set an Authorization header, so the web client sends
// the token as a subprotocol: `Sec-WebSocket-Protocol: operon.bearer.<jwt>`. The
// broker authenticates from it, then echoes the same subprotocol back so the
// handshake completes (browsers fail the open if the server selects none).
const bearerSubprotocolPrefix = "operon.bearer."

// isWebSocketUpgrade reports whether r is a WebSocket handshake (so handleProxy
// branches to the raw-WS tunnel instead of the HTTP request bridge).
func isWebSocketUpgrade(r *http.Request) bool {
	return strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
}

// handleWSProxy tunnels a browser WebSocket (e.g. /api/terminal/ws) to the addressed
// agent's local backend over the agent's existing connection. The browser WS becomes
// a logical stream keyed by a fresh request id; ws-open / ws-msg / ws-close frames
// carry it.
func (s *Server) handleWSProxy(w http.ResponseWriter, r *http.Request, uid, nid, rest string) {
	// Auth: the token rides in the Sec-WebSocket-Protocol subprotocol (browsers can't
	// set Authorization on a WS). Same multi-tenant gate as the HTTP path: the token's
	// user must equal the path user.
	subproto, token := bearerFromSubprotocols(r.Header.Get("Sec-WebSocket-Protocol"))
	if token == "" {
		http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
		return
	}
	claims, err := s.auth.verify(token)
	if err != nil || (claims.Typ != "access" && claims.Typ != "node") {
		http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
		return
	}
	if claims.Subject != uid {
		http.Error(w, `{"error":"forbidden"}`, http.StatusForbidden)
		return
	}
	// Another machine of the account (its server opening a terminal there): the
	// same gate as a node-token HTTP request in handleProxy.
	var source NodeRow
	if claims.Typ == "node" {
		if claims.NodeID == nid || !nodeDelegationRoute(http.MethodGet, rest) {
			http.Error(w, `{"error":"forbidden"}`, http.StatusForbidden)
			return
		}
		from, fromActive := s.delegationNode(uid, claims.NodeID)
		to, toActive := s.delegationNode(uid, nid)
		if !fromActive || !toActive {
			http.Error(w, `{"error":"forbidden"}`, http.StatusForbidden)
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

	bws, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		// Browser origin differs from the broker; we authenticate via the token, not
		// the Origin. Echo the bearer subprotocol so the handshake completes.
		InsecureSkipVerify: true,
		Subprotocols:       []string{subproto},
	})
	if err != nil {
		return
	}
	bws.SetReadLimit(maxWSMessage)
	defer bws.CloseNow()

	id := conn.nextID()
	path := "/api/" + rest
	query := ""
	if r.URL.RawQuery != "" {
		query = "?" + r.URL.RawQuery
	}

	// Bind the stream to a cancelable context so either pump direction (or the agent
	// connection dying) tears the whole thing down.
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	headers := sanitizeWSHeaders(r.Header)
	if source.ID != "" {
		headers[delegationSourceHeader] = []string{source.ID}
		headers[delegationPublicKeyHeader] = []string{source.DelegationPublicKey}
	}
	st := conn.openWS(id, path, query, headers)
	defer conn.finish(st, "client_disconnected")
	slog.Debug("broker: ws tunnel open", "user", uid, "node", nid, "id", id, "path", path)

	// browser → agent: read browser frames, forward as ws-msg.
	go func() {
		defer cancel()
		for {
			typ, data, err := bws.Read(ctx)
			if err != nil {
				return
			}
			conn.sendWSMsg(st, data, typ == websocket.MessageBinary)
		}
	}()

	// agent → browser: drain stream events, write to the browser WS. Single writer.
	var partial []byte
	for {
		ev, ok := st.next()
		if !ok {
			select {
			case <-st.notify:
				continue
			case <-st.ctx.Done():
				return
			case <-ctx.Done():
				return
			}
		}
		switch ev.kind {
		case evWSAck:
			if ev.frame.OK != nil && !*ev.frame.OK {
				bws.Close(websocket.StatusBadGateway, "agent rejected ws")
				return
			}
		case evWSMsg:
			// Granted on receipt, not on the final write: a message larger than the
			// window could otherwise never finish arriving.
			st.consumed(len(ev.data))
			if len(partial)+len(ev.data) > maxWSMessage {
				bws.Close(websocket.StatusMessageTooBig, "message too large")
				return
			}
			if ev.more || len(partial) > 0 {
				partial = append(partial, ev.data...)
				if ev.more {
					continue
				}
				ev.data, partial = partial, nil
			}
			typ := websocket.MessageText
			if ev.bin {
				typ = websocket.MessageBinary
			}
			wctx, done := context.WithTimeout(ctx, streamWriteTimeout)
			err := bws.Write(wctx, typ, ev.data)
			done()
			if err != nil {
				writeFailure(err)
				return
			}
		case evWSClose, evError:
			code := websocket.StatusCode(ev.frame.WSCode)
			if ev.kind == evError {
				code = websocket.StatusInternalError
			} else if code == 0 {
				code = websocket.StatusNormalClosure
			}
			bws.Close(code, truncateReason(firstNonEmpty(ev.frame.Reason, ev.frame.Code)))
			return
		}
	}
}

// sanitizeWSHeaders is sanitizeReqHeaders plus dropping the WS handshake headers —
// in particular Sec-WebSocket-Protocol, which carries the bearer token and must not
// be forwarded to the agent (the agent dials the local WS itself and ignores these).
func sanitizeWSHeaders(h http.Header) map[string][]string {
	out := sanitizeReqHeaders(h)
	for k := range out {
		if strings.HasPrefix(k, "sec-websocket") {
			delete(out, k)
		}
	}
	return out
}

// bearerFromSubprotocols scans the comma-separated Sec-WebSocket-Protocol header for
// the `operon.bearer.<token>` entry and returns (fullSubprotocol, token). The full
// value must be echoed back verbatim on Accept.
func bearerFromSubprotocols(header string) (subproto, token string) {
	for _, p := range strings.Split(header, ",") {
		p = strings.TrimSpace(p)
		if strings.HasPrefix(p, bearerSubprotocolPrefix) {
			return p, strings.TrimPrefix(p, bearerSubprotocolPrefix)
		}
	}
	return "", ""
}

// truncateReason keeps WS close reasons within the 123-byte protocol limit.
func truncateReason(s string) string {
	if len(s) > 123 {
		return s[:123]
	}
	return s
}
