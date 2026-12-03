package main

import (
	"context"
	"errors"
	"io"
	"sync"
	"time"
)

// stream.go is one tunneled exchange: a browser request (or terminal WebSocket) on
// one side, the node on the other. Every stream owns its queue, its sequence
// numbers and its flow-control window, and nothing in the broker waits for a stream
// on behalf of another one: admitting uplink frames never blocks, and only the
// handler serving a stream ever waits for that stream's browser.

const (
	// streamWindow is how many response bytes a node may have outstanding on one
	// stream: sent, but not yet written to the browser and granted back. It is both
	// the memory bound per stream and the ceiling on per-stream throughput
	// (window / round trip), so it is sized for a long fat path rather than a LAN.
	streamWindow = 1 << 20
	// windowGrantStep batches grants: one control frame per quarter window.
	windowGrantStep = streamWindow / 4
	// maxWSMessage bounds one reassembled WebSocket message, either direction.
	maxWSMessage = 16 << 20
	// maxParcelsAhead is how many parcels of one stream may be in flight at once, and so
	// how far one may arrive ahead of its turn. Node and broker must agree on it
	// (tunnel-agent/src/uplink.ts).
	maxParcelsAhead = 3
)

var (
	errStreamGone = errors.New("stream gone")
	errStreamGap  = errors.New("stream sequence gap")
	errStreamFlow = errors.New("stream exceeded its window")
)

// streamEvent is one step of a stream, in order, for the handler serving it.
type streamEvent struct {
	kind  int
	frame *Frame // head / error / ws-ack / ws-close
	data  []byte // chunk / ws message fragment
	bin   bool   // ws message is binary
	more  bool   // ws message continues in the next event
}

const (
	evHead = iota
	evChunk
	evEnd
	evError
	evWSAck
	evWSMsg
	evWSClose
)

type stream struct {
	id     string
	conn   *AgentConn
	ws     bool
	opened time.Time

	// ctx ends with the connection, not the browser request: the handler watches the
	// browser separately. cancel is idempotent.
	ctx    context.Context
	cancel context.CancelFunc

	// body is the request body when it is too large to ride in the `req` frame; the
	// node fetches it at GET /agent/body. Nil otherwise.
	body *pulledBody

	// notify wakes the handler; capacity 1, so signalling never blocks.
	notify chan struct{}

	mu          sync.Mutex
	lastSeq     uint64
	early       map[uint64]admitted // parcels that overtook the one before them
	queue       []streamEvent
	outstanding int  // bytes received and not granted back yet
	ungranted   int  // bytes consumed, waiting for the next grant
	ended       bool // the node sent its last frame
	closed      bool // removed from the connection; late frames are refused
}

// admitted is a decoded parcel: its events, and whether the stream ends with it.
type admitted struct {
	events []streamEvent
	ended  bool
}

// apply admits one parcel: the run of frames a node sent under one sequence number.
// Parcels of a stream may overtake each other on the way (each is its own POST); they
// take effect in order. A retry carries the same seq and is a no-op. It never blocks —
// a window the node must respect is what bounds the queue, so a slow browser cannot
// hold the POST that carried its bytes.
func (s *stream) apply(p upParcel) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, early := s.early[p.Seq]; early || p.Seq <= s.lastSeq {
		return nil
	}
	if s.closed || s.ended {
		return errStreamGone
	}
	if p.Seq >= s.lastSeq+1+maxParcelsAhead {
		return errStreamGap
	}
	events := make([]streamEvent, 0, len(p.Frames))
	bytes := 0
	ended := false
	for i := range p.Frames {
		f := &p.Frames[i]
		if ended {
			break // nothing may follow the last frame
		}
		switch f.T {
		case FrameResHead:
			events = append(events, streamEvent{kind: evHead, frame: f})
		case FrameResChunk:
			b := decodeData(f.Data, f.Enc)
			bytes += len(b)
			events = append(events, streamEvent{kind: evChunk, data: b})
		case FrameResEnd:
			events = append(events, streamEvent{kind: evEnd})
			ended = true
		case FrameResError:
			events = append(events, streamEvent{kind: evError, frame: f})
			ended = true
		case FrameWSAck:
			events = append(events, streamEvent{kind: evWSAck, frame: f})
		case FrameWSMsg:
			b := decodeData(f.Data, f.Enc)
			bytes += len(b)
			events = append(events, streamEvent{kind: evWSMsg, data: b, bin: f.Bin, more: f.More})
		case FrameWSClose:
			events = append(events, streamEvent{kind: evWSClose, frame: f})
			ended = true
		}
	}
	if s.outstanding+bytes > streamWindow {
		return errStreamFlow
	}
	s.outstanding += bytes
	if s.early == nil {
		s.early = make(map[uint64]admitted)
	}
	s.early[p.Seq] = admitted{events: events, ended: ended}
	for !s.ended {
		next, ok := s.early[s.lastSeq+1]
		if !ok {
			return nil
		}
		delete(s.early, s.lastSeq+1)
		s.lastSeq++
		s.queue = append(s.queue, next.events...)
		s.ended = next.ended
		s.wake()
	}
	return nil
}

// fail queues an error as the stream's last event. Used when the stream itself broke
// the protocol: only its own browser request hears about it.
func (s *stream) fail(status int, code, message string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.ended {
		return
	}
	s.ended = true
	s.queue = append(s.queue, streamEvent{kind: evError, frame: &Frame{T: FrameResError, Status: status, Code: code, Message: message}})
	s.wake()
}

func (s *stream) wake() {
	select {
	case s.notify <- struct{}{}:
	default:
	}
}

// next takes the oldest queued event.
func (s *stream) next() (streamEvent, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.queue) == 0 {
		s.queue = nil // let go of the drained backing array
		return streamEvent{}, false
	}
	ev := s.queue[0]
	s.queue[0] = streamEvent{}
	s.queue = s.queue[1:]
	return ev, true
}

// consumed reports n bytes as written to the browser, and grants the node room for
// as many more once a quarter window has built up.
func (s *stream) consumed(n int) {
	s.mu.Lock()
	s.ungranted += n
	grant := 0
	if s.ungranted >= windowGrantStep && !s.ended && !s.closed {
		grant = s.ungranted
		s.ungranted = 0
		s.outstanding -= grant
	}
	s.mu.Unlock()
	if grant > 0 {
		s.conn.sendUrgent(&Frame{T: FrameWindow, ID: s.id, Bytes: grant})
	}
}

func (s *stream) close() {
	s.mu.Lock()
	s.closed = true
	s.mu.Unlock()
	s.cancel()
}

// queuedBytes is the backlog waiting for the browser (metrics).
func (s *stream) queuedBytes() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.outstanding - s.ungranted
}

// pulledBody is a request body handed to the node over GET /agent/body instead of
// inside the `req` frame. It is read once, straight from the browser's upload.
type pulledBody struct {
	src  io.Reader
	size int64 // -1 when unknown

	mu      sync.Mutex
	taken   bool
	closed  bool
	unblock []func() // force a blocked read/write of the copy to return
	done    chan struct{}
}

func newPulledBody(src io.Reader, size int64) *pulledBody {
	return &pulledBody{src: src, size: size, done: make(chan struct{})}
}

// take claims the body; it succeeds once. The caller must call finish.
func (b *pulledBody) take(unblock func()) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.taken || b.closed {
		return false
	}
	b.taken = true
	b.unblock = append(b.unblock, unblock)
	return true
}

func (b *pulledBody) isTaken() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.taken
}

func (b *pulledBody) finish() { close(b.done) }

// onAbort adds a way to make a copy blocked on the browser's upload return.
func (b *pulledBody) onAbort(unblock func()) {
	b.mu.Lock()
	b.unblock = append(b.unblock, unblock)
	b.mu.Unlock()
}

// release refuses later pulls and waits out one in progress: the source belongs to
// the browser's request and must not be read once its handler returned.
func (b *pulledBody) release() {
	b.mu.Lock()
	b.closed = true
	taken := b.taken
	unblock := b.unblock
	b.mu.Unlock()
	if !taken {
		return
	}
	select {
	case <-b.done:
		return
	default:
	}
	for _, f := range unblock {
		f()
	}
	<-b.done
}
