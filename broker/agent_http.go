package main

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// agent_http.go is the node↔broker transport: a control channel plus independent
// requests, correlated by a broker-minted connId.
//
//   1. GET  /agent/down?v=2        — authenticate, mint connId, register, emit `welcome`,
//                                    then stream small control frames.
//   2. POST /agent/up?connId=      — parcels of response data. Many at once; one parcel
//                                    per stream in flight. Never waits on a browser.
//   3. GET  /agent/body?connId=&id= — one large request body, straight from the
//                                    browser's upload. Independent of everything else.
//
// The downlink alone defines the connection's lifetime. The other two may fail and
// affect only the streams they carry.
//
// Node auth is a normal Bearer header on all three.

// ConnTable indexes live conns by connId so each uplink POST can find its
// connection. Note this is a lookup, not a take: a conn is added when its downlink
// opens and removed only when that downlink closes.
type ConnTable struct {
	mu sync.Mutex
	m  map[string]*AgentConn
}

func NewConnTable() *ConnTable {
	return &ConnTable{m: make(map[string]*AgentConn)}
}

func (t *ConnTable) add(id string, c *AgentConn) {
	t.mu.Lock()
	t.m[id] = c
	t.mu.Unlock()
}

func (t *ConnTable) get(id string) *AgentConn {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.m[id]
}

// remove drops the mapping only if it still points at c, so a superseded conn
// tearing down late can't unmap its replacement.
func (t *ConnTable) remove(id string, c *AgentConn) {
	t.mu.Lock()
	if t.m[id] == c {
		delete(t.m, id)
	}
	t.mu.Unlock()
}

func (t *ConnTable) Count() int {
	t.mu.Lock()
	defer t.mu.Unlock()
	return len(t.m)
}

// maxUpBytes caps one uplink POST. The node aims for 256 KB of payload; this leaves
// room for JSON escaping and headers.
const maxUpBytes = 4 << 20

const nodeDeviceHeader = "x-operon-device"

// Must stay in sync with shared/machine-device.ts MACHINE_DEVICES.
var validNodeDevices = map[string]struct{}{
	"macmini": {}, "macbook-air": {}, "macbook-pro": {}, "macbook-neo": {},
	"macbook": {}, "imac": {}, "macstudio": {}, "macpro": {},
	"server": {}, "windows-laptop": {}, "windows-desktop": {},
	"linux-laptop": {}, "linux-desktop": {}, "laptop": {}, "computer": {},
}

func validNodeDevice(device string) bool {
	_, ok := validNodeDevices[device]
	return ok
}

// requireNode verifies a node JWT (RS256, offline) from the Authorization header.
func (s *Server) requireNode(r *http.Request) (*Claims, error) {
	authz := r.Header.Get("Authorization")
	if !strings.HasPrefix(authz, "Bearer ") {
		return nil, errors.New("missing bearer token")
	}
	c, err := s.auth.verify(strings.TrimPrefix(authz, "Bearer "))
	if err != nil {
		return nil, err
	}
	if c.Typ != "node" {
		return nil, errors.New("not a node token")
	}
	return c, nil
}

// handleAgentDown: GET /agent/down — the SSE downlink. Authenticates, creates the
// AgentConn, and serves frames until the node disconnects.
func (s *Server) handleAgentDown(w http.ResponseWriter, r *http.Request) {
	claims, err := s.requireNode(r)
	if err != nil {
		http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
		return
	}
	if r.URL.Query().Get("v") != strconv.Itoa(tunnelProtocol) {
		writeBrokerError(w, http.StatusUpgradeRequired, "unsupported_version", "Update Operon on this machine to connect.")
		return
	}
	if s.lifecycle.IsDraining() {
		writeServerDraining(w)
		return
	}
	// The authoritative userId/nodeId come from the CLAIMS, never self-reported query
	// params — that is the multi-tenant trust boundary.
	node, ok, err := s.store.GetNode(claims.NodeID)
	if err != nil {
		// DB blip is infra, not auth: 503 so the node backs off and retries instead of
		// treating it as a permanent rejection.
		http.Error(w, `{"error":"internal"}`, http.StatusServiceUnavailable)
		return
	}
	if !ok || node.RevokedAt != 0 || node.UserID != claims.Subject {
		http.Error(w, `{"error":"node revoked or unknown"}`, http.StatusForbidden)
		return
	}
	if key := r.Header.Get(delegationPublicKeyHeader); key != "" && key != node.DelegationPublicKey {
		if !validDelegationPublicKey(key) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_delegation_key"})
			return
		}
		if err := s.store.setDelegationPublicKey(r.Context(), node, key); err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "delegation_key_registration_failed"})
			return
		}
	}
	if dev := strings.TrimSpace(r.Header.Get(nodeDeviceHeader)); dev != "" && dev != node.Device && validNodeDevice(dev) {
		if err := s.store.SetNodeDevice(r.Context(), node.ID, node.UserID, dev); err != nil {
			slog.Warn("set node device failed", "nodeId", node.ID, "err", err)
		}
	}
	userID := claims.Subject
	nodeID := claims.NodeID
	label := node.Label
	if label == "" {
		label = r.URL.Query().Get("label")
	}
	s.store.TouchNode(nodeID)

	connID := newConnID()
	c := newAgentConn(connID, userID, nodeID, label, newSessionID())

	// Opening the downlink IS the connection: the node can serve requests the moment
	// it has `welcome`, and its replies ride on POSTs that need no prior attach. So
	// everything that used to wait for the uplink to arrive happens here.
	s.conns.add(connID, c)
	defer s.conns.remove(connID, c)
	defer c.cancel()

	if old := s.reg.Register(userID, nodeID, c); old != nil {
		old.sendUrgent(&Frame{T: FrameClose, Code: "superseded", Message: "another agent connected for this node"})
		old.cancel()
	}
	defer s.reg.Unregister(userID, nodeID, c)

	// Publish (and keep fresh) the node→owner and conn→owner routes for the front
	// router; every uplink POST is routed by the latter. Drops the node if the
	// directory becomes unreachable, so a zombie owner can't hold an unroutable node.
	// A newer conn for this node on ANOTHER instance supersedes this one the same way a
	// local reconnect does (Register above); see Directory.heartbeatRoutes.
	supersede := func() {
		c.sendUrgent(&Frame{T: FrameClose, Code: "superseded", Message: "another agent connected for this node"})
		c.cancel()
	}
	go s.dir.heartbeatRoutes(c.ctx, userID, nodeID, connID, supersede, c.cancel)

	// The node dropping the SSE stream cancels the whole connection (so the write loop
	// unblocks even with no frame pending).
	go func() {
		<-r.Context().Done()
		c.cancel()
	}()

	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-cache")
	h.Set("Connection", "keep-alive")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	// Written before the loop starts, so it precedes any request already queued.
	if err := writeSSEFrame(w, http.NewResponseController(w), &Frame{
		T:           FrameWelcome,
		Protocol:    tunnelProtocol,
		ConnID:      connID,
		SessionID:   c.sessionID,
		UserID:      userID,
		NodeID:      nodeID,
		HeartbeatMs: 15000,
		Window:      streamWindow,
	}); err != nil {
		return
	}
	go c.heartbeat()
	slog.Info("broker: agent online", "user", userID, "node", nodeID, "label", label, "session", c.sessionID)
	// Webhooks that arrived while this node was offline.
	go s.drainWebhookQueue(userID, nodeID)

	c.runWriteLoop(w) // blocks until the connection ends
	slog.Info("broker: agent offline", "user", userID, "node", nodeID, "conn", connID)
}

func validDelegationPublicKey(key string) bool {
	raw, err := base64.StdEncoding.Strict().DecodeString(key)
	return err == nil && len(raw) == 32 && base64.StdEncoding.EncodeToString(raw) == key
}

// nodeConn authenticates a node request against the connection it names. It writes
// the refusal itself; every one of them tells the node to reconnect.
func (s *Server) nodeConn(w http.ResponseWriter, r *http.Request) *AgentConn {
	claims, err := s.requireNode(r)
	if err != nil {
		http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
		return nil
	}
	c := s.conns.get(r.URL.Query().Get("connId"))
	if c == nil {
		// OpenResty routes by connId to the instance holding the downlink. A miss
		// means the conn is gone or the route is stale.
		http.Error(w, `{"error":"unknown_conn"}`, http.StatusNotFound)
		return nil
	}
	// The token must match the conn's owner — connId alone is not enough.
	if c.userID != claims.Subject || c.nodeID != claims.NodeID {
		http.Error(w, `{"error":"forbidden"}`, http.StatusForbidden)
		return nil
	}
	return c
}

// handleAgentUp: POST /agent/up?connId= — parcels of response data (or none, the
// node's keepalive). Admitting them never blocks, so this returns as soon as the
// bytes are in; the node may retry any POST, and parcels dedup by sequence number.
func (s *Server) handleAgentUp(w http.ResponseWriter, r *http.Request) {
	c := s.nodeConn(w, r)
	if c == nil {
		return
	}
	start := time.Now()
	body := &activityReader{r: http.MaxBytesReader(w, r.Body, maxUpBytes), conn: c}
	raw, err := io.ReadAll(body)
	if err != nil {
		// Cut short (or over the cap): the node retries a short one under the same seqs.
		http.Error(w, `{"error":"bad_request"}`, http.StatusRequestTimeout)
		return
	}
	var req upRequest
	if err := json.Unmarshal(raw, &req); err != nil {
		http.Error(w, `{"error":"bad_batch"}`, http.StatusBadRequest)
		return
	}
	c.touch()
	uplinkBytes.Observe(float64(len(raw)))
	uplinkSeconds.Observe(time.Since(start).Seconds())
	writeJSON(w, http.StatusOK, upResponse{Gone: c.applyParcels(req.Parcels)})
}

// activityReader counts every byte off an uplink POST as a sign of life, so a slow
// upload is never mistaken for a silent node.
type activityReader struct {
	r    io.Reader
	conn *AgentConn
}

func (a *activityReader) Read(p []byte) (int, error) {
	n, err := a.r.Read(p)
	if n > 0 {
		a.conn.touch()
	}
	return n, err
}

// handleAgentBody: GET /agent/body?connId=&id= — hands the node a request body too
// large for a `req` frame, copying straight from the browser's upload. It can be
// claimed once. A broken copy is cut off, never ended cleanly, so the node cannot
// mistake part of a body for the whole.
func (s *Server) handleAgentBody(w http.ResponseWriter, r *http.Request) {
	c := s.nodeConn(w, r)
	if c == nil {
		return
	}
	st := c.getStream(r.URL.Query().Get("id"))
	if st == nil || st.body == nil {
		http.Error(w, `{"error":"unknown_body"}`, http.StatusGone)
		return
	}
	rc := http.NewResponseController(w)
	if !st.body.take(func() { _ = rc.SetWriteDeadline(time.Now()) }) {
		http.Error(w, `{"error":"body_taken"}`, http.StatusGone)
		return
	}
	defer st.body.finish()

	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Cache-Control", "no-store")
	if st.body.size >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(st.body.size, 10))
	}
	w.WriteHeader(http.StatusOK)
	_ = rc.Flush() // the node learns the claim succeeded even if the browser uploads slowly
	buf := make([]byte, 32<<10)
	for {
		n, err := st.body.src.Read(buf)
		if n > 0 {
			_ = rc.SetWriteDeadline(time.Now().Add(streamWriteTimeout))
			if _, werr := w.Write(buf[:n]); werr != nil {
				panic(http.ErrAbortHandler)
			}
			if rc.Flush() != nil {
				panic(http.ErrAbortHandler)
			}
		}
		if err == io.EOF {
			_ = rc.SetWriteDeadline(time.Time{})
			return
		}
		if err != nil {
			panic(http.ErrAbortHandler)
		}
	}
}

func newConnID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func newSessionID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
