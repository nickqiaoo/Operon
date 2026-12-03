package main

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

// AgentConn is one node's tunnel: a long-lived SSE downlink carrying small control
// frames, plus whatever HTTP requests the node makes against it — concurrent POSTs
// with response data (POST /agent/up) and GETs for large request bodies
// (GET /agent/body). The downlink alone defines its lifetime.
//
// There is no uplink queue and no dispatch loop. A POST hands each parcel straight to
// the stream it belongs to (stream.apply), which never blocks, so no stream can hold
// up another one, the POST that carried it, or the node.
type AgentConn struct {
	connID    string
	userID    string
	nodeID    string
	label     string
	sessionID string

	ctx    context.Context // connection lifetime; cancelled on teardown
	cancel context.CancelFunc

	// Downlink queues. `urgent` (welcome, ping, cancel, window, close) overtakes
	// `normal` (requests, WebSocket frames); within each, order is kept.
	urgent chan *Frame
	normal chan *Frame

	// lastUpAt is the last time anything arrived from the node, counted while a POST
	// is still being read — see uplinkStallTimeout.
	lastUpAt atomic.Int64

	mu      sync.Mutex
	streams map[string]*stream
	seq     uint64
}

// uplinkStallTimeout bounds how long a conn may go without a single byte from the
// node before it is presumed gone. The node posts a keepalive every 15s on its own
// schedule, independent of response data, so this is two lost ones in a row.
//
// It has to be this short because the downlink cannot tell us: behind a CDN, a node
// that vanished (lid closed, network drop) leaves the SSE stream accepting writes.
// Until this fires the node stays listed online and requests to it hang.
//
// A slow upload is not silence: bytes count as they are read off a POST, so a large
// batch on a poor line never looks like a dead node.
const uplinkStallTimeout = 45 * time.Second

// downlinkWriteTimeout bounds writing one downlink frame. Frames are small (a request
// body is never inlined past maxInlineBody), so failing this means a dead socket.
const downlinkWriteTimeout = 20 * time.Second

type AgentConnStats struct {
	PendingRequests int
	WSStreams       int
	QueuedBytes     int
	MaxQueuedBytes  int
}

func newAgentConn(connID, userID, nodeID, label, sessionID string) *AgentConn {
	ctx, cancel := context.WithCancel(context.Background())
	c := &AgentConn{
		connID:    connID,
		userID:    userID,
		nodeID:    nodeID,
		label:     label,
		sessionID: sessionID,
		ctx:       ctx,
		cancel:    cancel,
		urgent:    make(chan *Frame, 256),
		normal:    make(chan *Frame, 64),
		streams:   make(map[string]*stream),
	}
	c.touch()
	return c
}

func (c *AgentConn) touch() { c.lastUpAt.Store(time.Now().UnixMilli()) }

func (c *AgentConn) nextID() string {
	n := atomic.AddUint64(&c.seq, 1)
	return c.sessionID + "-" + strconv.FormatUint(n, 10)
}

// sendUrgent queues a control frame ahead of requests.
func (c *AgentConn) sendUrgent(f *Frame) {
	select {
	case c.urgent <- f:
	case <-c.ctx.Done():
	}
}

// send queues a request or WebSocket frame.
func (c *AgentConn) send(f *Frame) {
	select {
	case c.normal <- f:
	case <-c.ctx.Done():
	}
}

// runWriteLoop is the sole downlink writer: `data: <json>\n\n` per frame. Runs inside
// the GET /agent/down handler; returns when the connection is cancelled or a write fails.
func (c *AgentConn) runWriteLoop(w http.ResponseWriter) {
	rc := http.NewResponseController(w)
	for {
		var f *Frame
		select {
		case f = <-c.urgent:
		default:
			select {
			case f = <-c.urgent:
			case f = <-c.normal:
			case <-c.ctx.Done():
				return
			}
		}
		// Abandoned while it waited: its cancel already went ahead of it.
		if f.stream != nil && f.stream.ctx.Err() != nil {
			continue
		}
		if err := writeSSEFrame(w, rc, f); err != nil {
			c.cancel()
			return
		}
	}
}

func writeSSEFrame(w http.ResponseWriter, rc *http.ResponseController, f *Frame) error {
	data, err := json.Marshal(f)
	if err != nil {
		return nil // nothing that can be sent; not the connection's fault
	}
	buf := make([]byte, 0, len(data)+8)
	buf = append(buf, "data: "...)
	buf = append(buf, data...)
	buf = append(buf, "\n\n"...)
	_ = rc.SetWriteDeadline(time.Now().Add(downlinkWriteTimeout))
	if _, err := w.Write(buf); err != nil {
		return err
	}
	return rc.Flush()
}

// heartbeat drives both halves of liveness. Downlink: the ping is a WRITE, so a dead
// socket surfaces. Uplink: there is no socket to probe, so watch lastUpAt.
func (c *AgentConn) heartbeat() {
	t := time.NewTicker(15 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-t.C:
			if stalled, since := c.uplinkStalled(time.Now()); stalled {
				uplinkStallDrops.Inc()
				slog.Warn("broker: node silent, dropping conn",
					"node", c.nodeID, "conn", c.connID, "silent_for", since.Round(time.Second).String())
				c.cancel()
				return
			}
			c.sendUrgent(&Frame{T: FramePing, TS: time.Now().UnixMilli()})
		case <-c.ctx.Done():
			return
		}
	}
}

func (c *AgentConn) uplinkStalled(now time.Time) (bool, time.Duration) {
	since := now.Sub(time.UnixMilli(c.lastUpAt.Load()))
	return since > uplinkStallTimeout, since
}

// applyParcels hands each parcel to its stream and returns the ids of streams that
// are gone. A stream that broke the protocol is failed on its own; the connection and
// every other stream carry on.
func (c *AgentConn) applyParcels(parcels []upParcel) (gone []string) {
	for i := range parcels {
		p := parcels[i]
		st := c.getStream(p.ID)
		if st == nil {
			gone = append(gone, p.ID)
			continue
		}
		switch err := st.apply(p); err {
		case nil:
			st.mu.Lock()
			ended := st.ended
			st.mu.Unlock()
			if ended {
				c.forget(p.ID)
			}
		case errStreamGone:
			gone = append(gone, p.ID)
		default:
			slog.Warn("broker: stream protocol error", "node", c.nodeID, "stream", p.ID, "seq", p.Seq, "err", err)
			st.fail(http.StatusBadGateway, "tunnel_protocol", err.Error())
			c.forget(p.ID)
			gone = append(gone, p.ID)
		}
	}
	return gone
}

// openRequest registers a stream for a browser request and queues its `req` frame.
// The handler drains the stream and must call finish when it is done with it.
func (c *AgentConn) openRequest(f *Frame, body *pulledBody) *stream {
	st := c.newStream(f.ID, false)
	st.body = body
	f.T = FrameReq
	f.BodyRef = body != nil
	f.stream = st
	c.register(st)
	c.send(f)
	return st
}

// openWS registers a stream for a browser WebSocket and queues its ws-open frame.
func (c *AgentConn) openWS(id, path, query string, headers map[string][]string) *stream {
	st := c.newStream(id, true)
	c.register(st)
	c.send(&Frame{T: FrameWSOpen, ID: id, Path: path, Query: query, Headers: headers})
	return st
}

func (c *AgentConn) newStream(id string, ws bool) *stream {
	ctx, cancel := context.WithCancel(c.ctx)
	return &stream{
		id: id, conn: c, ws: ws, opened: time.Now(),
		ctx: ctx, cancel: cancel, notify: make(chan struct{}, 1),
	}
}

func (c *AgentConn) register(st *stream) {
	c.mu.Lock()
	c.streams[st.id] = st
	c.mu.Unlock()
}

func (c *AgentConn) getStream(id string) *stream {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.streams[id]
}

// forget stops routing uplink parcels to the stream and reports whether it was still
// registered. What it already queued stays for its handler to drain.
func (c *AgentConn) forget(id string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	_, ok := c.streams[id]
	delete(c.streams, id)
	return ok
}

// finish releases a stream. If the node had not finished it — the browser left, or
// stopped reading — the node is told to drop it. Idempotent.
func (c *AgentConn) finish(st *stream, reason string) {
	unfinished := c.forget(st.id)
	st.close()
	switch {
	case !unfinished:
	case st.ws:
		// In order behind the messages the browser sent before it closed.
		c.send(&Frame{T: FrameWSClose, ID: st.id, WSCode: 1000, Reason: reason})
	default:
		c.sendUrgent(&Frame{T: FrameCancel, ID: st.id, Reason: reason})
	}
}

// sendWSMsg forwards one browser→node WebSocket message, split so a large paste never
// occupies the downlink for long.
func (c *AgentConn) sendWSMsg(st *stream, data []byte, bin bool) {
	for {
		n := min(len(data), wsFragmentBytes)
		d, enc := encodeBytes(data[:n])
		data = data[n:]
		c.send(&Frame{T: FrameWSMsg, ID: st.id, Data: d, Enc: enc, Bin: bin, More: len(data) > 0})
		if len(data) == 0 {
			return
		}
	}
}

// wsFragmentBytes is the most of one WebSocket message a single downlink frame carries.
const wsFragmentBytes = 32 << 10

func (c *AgentConn) Stats() AgentConnStats {
	c.mu.Lock()
	streams := make([]*stream, 0, len(c.streams))
	for _, st := range c.streams {
		streams = append(streams, st)
	}
	c.mu.Unlock()
	var out AgentConnStats
	for _, st := range streams {
		if st.ws {
			out.WSStreams++
		} else {
			out.PendingRequests++
		}
		n := st.queuedBytes()
		out.QueuedBytes += n
		out.MaxQueuedBytes = max(out.MaxQueuedBytes, n)
	}
	return out
}

func (c *AgentConn) closeIfIdleForDrain() bool {
	stats := c.Stats()
	if stats.PendingRequests != 0 || stats.WSStreams != 0 {
		return false
	}
	c.sendUrgent(&Frame{T: FrameClose, Code: "server_draining", Message: "broker is draining; reconnect"})
	c.cancel()
	return true
}
