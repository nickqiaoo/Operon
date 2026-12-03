package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// --- helpers ---

func testConn(t *testing.T) *AgentConn {
	t.Helper()
	c := newAgentConn("conn-1", "user-1", "node-1", "node", "sess")
	t.Cleanup(c.cancel)
	return c
}

func parcel(id string, seq uint64, frames ...Frame) upParcel {
	return upParcel{ID: id, Seq: seq, Frames: frames}
}

func chunk(data string) Frame { return Frame{T: FrameResChunk, Data: data} }

// drainText collects what a stream has queued: chunk data, with markers for the rest.
func drainText(st *stream) string {
	var b strings.Builder
	for {
		ev, ok := st.next()
		if !ok {
			return b.String()
		}
		switch ev.kind {
		case evHead:
			fmt.Fprintf(&b, "<%d>", ev.frame.Status)
		case evChunk:
			b.Write(ev.data)
		case evEnd:
			b.WriteString("<end>")
		case evError:
			fmt.Fprintf(&b, "<error %s>", ev.frame.Code)
		}
	}
}

// tunnel is a broker with one connected node, short of the store and registry: the
// downlink is really served, and node requests go through the real handlers.
type tunnel struct {
	s     *Server
	c     *AgentConn
	url   string
	token string

	mu     sync.Mutex
	frames []Frame
	seen   chan struct{}
	down   io.Closer
}

func newTunnel(t *testing.T) *tunnel {
	t.Helper()
	auth, err := NewAuth(t.TempDir() + "/key.pem")
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{auth: auth, conns: NewConnTable(), reg: NewRegistry(), lifecycle: NewLifecycle(nil, "")}
	c := newAgentConn("conn-1", "user-1", "node-1", "node", "sess")
	s.conns.add("conn-1", c)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /down", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		w.(http.Flusher).Flush()
		c.runWriteLoop(w)
	})
	mux.HandleFunc("POST /agent/up", s.handleAgentUp)
	mux.HandleFunc("GET /agent/body", s.handleAgentBody)
	mux.HandleFunc("/proxy", func(w http.ResponseWriter, r *http.Request) {
		f := &Frame{ID: c.nextID(), Method: r.Method, Path: "/api/x"}
		body, err := splitRequestBody(w, r, f)
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		serveStream(w, r, c, c.openRequest(f, body))
	})
	srv := httptest.NewServer(withMetrics(mux))
	token, err := auth.signNode("user-1", "node-1")
	if err != nil {
		t.Fatal(err)
	}
	tn := &tunnel{s: s, c: c, url: srv.URL, token: token, seen: make(chan struct{}, 1)}
	res, err := http.Get(srv.URL + "/down")
	if err != nil {
		t.Fatal(err)
	}
	tn.down = res.Body
	go tn.read(res.Body)
	t.Cleanup(func() {
		c.cancel()
		res.Body.Close()
		srv.CloseClientConnections()
		go srv.Close()
	})
	return tn
}

func (tn *tunnel) read(r io.Reader) {
	sc := bufio.NewScanner(r)
	sc.Buffer(nil, 1<<20)
	for sc.Scan() {
		data, ok := strings.CutPrefix(sc.Text(), "data: ")
		if !ok {
			continue
		}
		var f Frame
		if json.Unmarshal([]byte(data), &f) != nil {
			continue
		}
		tn.mu.Lock()
		tn.frames = append(tn.frames, f)
		tn.mu.Unlock()
	}
}

// waitFrame returns the first downlink frame matching ok.
func (tn *tunnel) waitFrame(t *testing.T, what string, ok func(Frame) bool) Frame {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		tn.mu.Lock()
		for _, f := range tn.frames {
			if ok(f) {
				tn.mu.Unlock()
				return f
			}
		}
		tn.mu.Unlock()
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("no %s frame", what)
	return Frame{}
}

func (tn *tunnel) post(t *testing.T, parcels ...upParcel) upResponse {
	t.Helper()
	body, _ := json.Marshal(upRequest{Parcels: parcels})
	req, _ := http.NewRequest(http.MethodPost, tn.url+"/agent/up?connId=conn-1", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+tn.token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("POST /agent/up = %d", res.StatusCode)
	}
	var out upResponse
	_ = json.NewDecoder(res.Body).Decode(&out)
	return out
}

func (tn *tunnel) pull(t *testing.T, id string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, tn.url+"/agent/body?connId=conn-1&id="+id, nil)
	req.Header.Set("Authorization", "Bearer "+tn.token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func withShortStall(t *testing.T) {
	old := streamWriteTimeout
	streamWriteTimeout = 300 * time.Millisecond
	t.Cleanup(func() { streamWriteTimeout = old })
}

// rawRequest opens a request whose response the test controls the reading of.
func rawRequest(t *testing.T, base, request string) net.Conn {
	t.Helper()
	nc, err := net.Dial("tcp", strings.TrimPrefix(base, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { nc.Close() })
	if _, err := io.WriteString(nc, request); err != nil {
		t.Fatal(err)
	}
	return nc
}

// --- sequence numbers belong to the stream ---

func TestParcelsKeepOrderAndDedupPerStream(t *testing.T) {
	c := testConn(t)
	a := c.openRequest(&Frame{ID: "a"}, nil)
	b := c.openRequest(&Frame{ID: "b"}, nil)

	c.applyParcels([]upParcel{parcel("a", 1, Frame{T: FrameResHead, Status: 200}, chunk("one "))})
	// b starts at its own 1, whatever a is at.
	c.applyParcels([]upParcel{parcel("b", 1, chunk("bee")), parcel("a", 2, chunk("two"))})
	// Retries, one of them arriving after its successor.
	c.applyParcels([]upParcel{parcel("a", 2, chunk("two"))})
	c.applyParcels([]upParcel{parcel("a", 1, chunk("one "))})
	c.applyParcels([]upParcel{parcel("a", 3, Frame{T: FrameResEnd})})

	if got := drainText(a); got != "<200>one two<end>" {
		t.Fatalf("a = %q", got)
	}
	if got := drainText(b); got != "bee" {
		t.Fatalf("b = %q", got)
	}
	// The last parcel's 200 was lost: its retry is harmless.
	if gone := c.applyParcels([]upParcel{parcel("a", 3, Frame{T: FrameResEnd})}); len(gone) != 1 || gone[0] != "a" {
		t.Fatalf("gone = %v", gone)
	}
}

// Each parcel is its own POST, so they may overtake each other; the browser still gets
// them in order, and a repeat of one that is waiting changes nothing.
func TestOvertakingParcelsWaitForTheirTurn(t *testing.T) {
	c := testConn(t)
	a := c.openRequest(&Frame{ID: "a"}, nil)
	c.applyParcels([]upParcel{parcel("a", 3, chunk("three"), Frame{T: FrameResEnd})})
	c.applyParcels([]upParcel{parcel("a", 2, chunk("two "))})
	c.applyParcels([]upParcel{parcel("a", 2, chunk("two "))})
	if got := drainText(a); got != "" {
		t.Fatalf("delivered out of order: %q", got)
	}
	c.applyParcels([]upParcel{parcel("a", 1, chunk("one "))})
	if got := drainText(a); got != "one two three<end>" {
		t.Fatalf("a = %q", got)
	}
}

func TestStreamGapFailsOnlyThatStream(t *testing.T) {
	c := testConn(t)
	a := c.openRequest(&Frame{ID: "a"}, nil)
	b := c.openRequest(&Frame{ID: "b"}, nil)
	gone := c.applyParcels([]upParcel{parcel("a", 1+maxParcelsAhead, chunk("x")), parcel("b", 1, chunk("y"))})
	if len(gone) != 1 || gone[0] != "a" {
		t.Fatalf("gone = %v", gone)
	}
	if got := drainText(a); got != "<error tunnel_protocol>" {
		t.Fatalf("a = %q", got)
	}
	if got := drainText(b); got != "y" {
		t.Fatalf("b = %q", got)
	}
	if c.ctx.Err() != nil {
		t.Fatal("the connection must survive one stream's protocol error")
	}
}

func TestWindowBoundsWhatOneStreamMayQueue(t *testing.T) {
	c := testConn(t)
	st := c.openRequest(&Frame{ID: "a"}, nil)
	full := strings.Repeat("x", streamWindow)
	if err := st.apply(parcel("a", 1, chunk(full))); err != nil {
		t.Fatal(err)
	}
	if err := st.apply(parcel("a", 2, chunk("y"))); !errors.Is(err, errStreamFlow) {
		t.Fatalf("over the window: err = %v", err)
	}
	// Consuming a quarter window grants it back.
	st.consumed(windowGrantStep)
	f := <-c.urgent
	if f.T != FrameWindow || f.ID != "a" || f.Bytes != windowGrantStep {
		t.Fatalf("grant = %+v", f)
	}
	if err := st.apply(parcel("a", 2, chunk(full[:windowGrantStep]))); err != nil {
		t.Fatalf("after the grant: %v", err)
	}
}

func TestUnknownStreamIsReportedGone(t *testing.T) {
	c := testConn(t)
	if gone := c.applyParcels([]upParcel{parcel("nope", 1, chunk("x"))}); len(gone) != 1 {
		t.Fatalf("gone = %v", gone)
	}
}

// --- liveness ---

func TestBytesOffASlowPostCountAsLife(t *testing.T) {
	c := testConn(t)
	now := time.Now()
	c.lastUpAt.Store(now.Add(-uplinkStallTimeout - time.Second).UnixMilli())
	if stalled, _ := c.uplinkStalled(now); !stalled {
		t.Fatal("silence past the timeout is a stall")
	}
	// Part of a POST arrives; it never finishes.
	r := &activityReader{r: io.MultiReader(strings.NewReader("{"), strings.NewReader("")), conn: c}
	_, _ = r.Read(make([]byte, 1))
	if stalled, _ := c.uplinkStalled(time.Now()); stalled {
		t.Fatal("a POST still uploading is not a silent node")
	}
}

// --- downlink ---

func TestControlFramesOvertakeRequests(t *testing.T) {
	c := testConn(t)
	for i := range 3 {
		c.openRequest(&Frame{ID: fmt.Sprint("r", i)}, nil)
	}
	c.sendUrgent(&Frame{T: FrameWindow, ID: "w"})
	rec := httptest.NewRecorder()
	go func() { time.Sleep(100 * time.Millisecond); c.cancel() }()
	c.runWriteLoop(rec)
	body := rec.Body.String()
	if strings.Index(body, `"t":"window"`) > strings.Index(body, `"t":"req"`) {
		t.Fatalf("window frame did not go first:\n%s", body)
	}
}

func TestAbandonedRequestIsNeverSent(t *testing.T) {
	c := testConn(t)
	gone := c.openRequest(&Frame{ID: "gone"}, nil)
	c.openRequest(&Frame{ID: "kept"}, nil)
	c.finish(gone, "client_disconnected")
	rec := httptest.NewRecorder()
	go func() { time.Sleep(100 * time.Millisecond); c.cancel() }()
	c.runWriteLoop(rec)
	body := rec.Body.String()
	if strings.Contains(body, `"t":"req","id":"gone"`) || !strings.Contains(body, `"t":"req","id":"kept"`) {
		t.Fatalf("unexpected frames:\n%s", body)
	}
}

func TestLargeWebSocketMessageIsSplit(t *testing.T) {
	c := testConn(t)
	st := c.openWS("ws", "/api/terminal/ws", "", nil)
	<-c.normal                                  // ws-open
	msg := strings.Repeat("é", wsFragmentBytes) // 2 bytes each, split mid-character
	go c.sendWSMsg(st, []byte(msg), false)
	var got []byte
	for {
		f := <-c.normal
		got = append(got, decodeData(f.Data, f.Enc)...)
		if !f.More {
			break
		}
	}
	if string(got) != msg {
		t.Fatal("fragments do not reassemble")
	}
}

// --- end to end: one stream must never hold up another ---

func (tn *tunnel) request(t *testing.T, n int) Frame {
	t.Helper()
	id := fmt.Sprintf("sess-%d", n)
	return tn.waitFrame(t, "req "+id, func(f Frame) bool { return f.T == FrameReq && f.ID == id })
}

func TestStalledBrowserDoesNotHoldUpOthers(t *testing.T) {
	withShortStall(t)
	tn := newTunnel(t)
	// A phone that asks and then never reads.
	stalled := rawRequest(t, tn.url, "GET /proxy HTTP/1.1\r\nHost: x\r\n\r\n")
	_ = stalled.(*net.TCPConn).SetReadBuffer(4 << 10)
	slow := tn.request(t, 1)
	seq := uint64(1)
	tn.post(t, parcel(slow.ID, seq, Frame{T: FrameResHead, Status: 200, Headers: map[string][]string{"Content-Type": {"text/event-stream"}}}))
	big := strings.Repeat("x", 128<<10)
	sent, window := 0, streamWindow
	var dropped bool
	for range 400 {
		if sent+len(big) > window {
			break
		}
		seq++
		sent += len(big)
		if out := tn.post(t, parcel(slow.ID, seq, chunk(big))); len(out.Gone) > 0 {
			dropped = true
			break
		}
	}

	// Meanwhile another request on the same node completes at once.
	start := time.Now()
	done := make(chan string, 1)
	go func() {
		res, err := http.Get(tn.url + "/proxy")
		if err != nil {
			done <- err.Error()
			return
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		done <- string(b)
	}()
	fast := tn.request(t, 2)
	tn.post(t, parcel(fast.ID, 1, Frame{T: FrameResHead, Status: 200}, chunk("hi"), Frame{T: FrameResEnd}))
	select {
	case got := <-done:
		if got != "hi" {
			t.Fatalf("fast = %q", got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("a stalled browser held up another request")
	}
	if d := time.Since(start); d > time.Second {
		t.Fatalf("fast request took %v", d)
	}
	// The stalled one is dropped on its own, and the node is told.
	if !dropped {
		// Keep feeding within the window until the socket buffers are full.
		for i := 0; i < 400 && !dropped; i++ {
			tn.mu.Lock()
			for _, f := range tn.frames {
				if f.T == FrameCancel && f.ID == slow.ID {
					dropped = true
				}
			}
			granted := 0
			for _, f := range tn.frames {
				if f.T == FrameWindow && f.ID == slow.ID {
					granted += f.Bytes
				}
			}
			tn.mu.Unlock()
			if !dropped && sent+len(big) <= streamWindow+granted {
				seq++
				sent += len(big)
				tn.post(t, parcel(slow.ID, seq, chunk(big)))
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	tn.waitFrame(t, "cancel", func(f Frame) bool { return f.T == FrameCancel && f.ID == slow.ID })
	if tn.c.ctx.Err() != nil {
		t.Fatal("the tunnel must survive a stalled browser")
	}
}

func TestLargeUploadDoesNotOccupyTheDownlink(t *testing.T) {
	tn := newTunnel(t)
	// A phone uploading 18 MB, half of it sent so far.
	size := 18 << 20
	up := rawRequest(t, tn.url, fmt.Sprintf("POST /proxy HTTP/1.1\r\nHost: x\r\nContent-Length: %d\r\n\r\n", size))
	req := tn.request(t, 1)
	if !req.BodyRef || req.Body != "" {
		t.Fatalf("a large body must not be in the frame: %+v", req)
	}
	res := tn.pull(t, req.ID)
	defer res.Body.Close()
	if res.ContentLength != int64(size) {
		t.Fatalf("content-length = %d", res.ContentLength)
	}
	// While it is in flight, a small request gets its frame at once.
	go func() { _, _ = http.Get(tn.url + "/proxy") }()
	tn.request(t, 2)

	go func() {
		buf := bytes.Repeat([]byte("a"), 1<<20)
		for range size >> 20 {
			if _, err := up.Write(buf); err != nil {
				return
			}
		}
	}()
	n, err := io.Copy(io.Discard, res.Body)
	if err != nil || n != int64(size) {
		t.Fatalf("pulled %d, %v", n, err)
	}
	tn.post(t, parcel(req.ID, 1, Frame{T: FrameResHead, Status: 201}, Frame{T: FrameResEnd}))
	line, _ := bufio.NewReader(up).ReadString('\n')
	if !strings.Contains(line, "201") {
		t.Fatalf("response = %q", line)
	}
}

func TestBodyIsPulledOnceAndOnlyByItsNode(t *testing.T) {
	tn := newTunnel(t)
	go func() {
		_, _ = http.Post(tn.url+"/proxy", "application/json", bytes.NewReader(bytes.Repeat([]byte("a"), maxInlineBody+1)))
	}()
	req := tn.request(t, 1)
	first := tn.pull(t, req.ID)
	b, err := io.ReadAll(first.Body)
	if err != nil || len(b) != maxInlineBody+1 {
		t.Fatalf("pulled %d, %v", len(b), err)
	}
	if second := tn.pull(t, req.ID); second.StatusCode != http.StatusGone {
		t.Fatalf("second pull = %d", second.StatusCode)
	}
	other, _ := tn.s.auth.signNode("user-1", "node-2")
	tn.token = other
	if foreign := tn.pull(t, req.ID); foreign.StatusCode != http.StatusForbidden {
		t.Fatalf("another node's pull = %d", foreign.StatusCode)
	}
}

func TestSmallBodyRidesInTheFrame(t *testing.T) {
	tn := newTunnel(t)
	go func() { _, _ = http.Post(tn.url+"/proxy", "application/json", strings.NewReader(`{"a":1}`)) }()
	if req := tn.request(t, 1); req.BodyRef || req.Body != `{"a":1}` {
		t.Fatalf("frame = %+v", req)
	}
}

// Part of a body must never pass for the whole: the node sees a broken read.
func TestUploadCutShortBreaksThePull(t *testing.T) {
	tn := newTunnel(t)
	up := rawRequest(t, tn.url, "POST /proxy HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n")
	half := strings.Repeat("a", maxInlineBody+100)
	fmt.Fprintf(up, "%x\r\n%s\r\n", len(half), half)
	req := tn.request(t, 1)
	res := tn.pull(t, req.ID)
	defer res.Body.Close()
	time.AfterFunc(100*time.Millisecond, func() { up.Close() })
	if _, err := io.ReadAll(res.Body); err == nil {
		t.Fatal("a body cut short ended cleanly")
	}
}

// The node may refuse before it read the whole upload.
func TestEarlyAnswerDuringUpload(t *testing.T) {
	tn := newTunnel(t)
	up := rawRequest(t, tn.url, "POST /proxy HTTP/1.1\r\nHost: x\r\nContent-Length: 10000000\r\n\r\n")
	_, _ = up.Write(bytes.Repeat([]byte("a"), 100<<10))
	req := tn.request(t, 1)
	res := tn.pull(t, req.ID)
	defer res.Body.Close()
	tn.post(t, parcel(req.ID, 1, Frame{T: FrameResHead, Status: 403}, chunk("no"), Frame{T: FrameResEnd}))
	_ = up.SetReadDeadline(time.Now().Add(3 * time.Second))
	line, err := bufio.NewReader(up).ReadString('\n')
	if err != nil || !strings.Contains(line, "403") {
		t.Fatalf("response = %q, %v", line, err)
	}
}

func TestBodyNotPulledTimesOut(t *testing.T) {
	old := bodyPullTimeout
	bodyPullTimeout = 100 * time.Millisecond
	t.Cleanup(func() { bodyPullTimeout = old })
	tn := newTunnel(t)
	res, err := http.Post(tn.url+"/proxy", "text/plain", bytes.NewReader(bytes.Repeat([]byte("a"), 100<<10)))
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusGatewayTimeout {
		t.Fatalf("status = %d", res.StatusCode)
	}
}

func TestNodeErrorMidStreamTruncatesTheResponse(t *testing.T) {
	tn := newTunnel(t)
	errc := make(chan error, 1)
	go func() {
		res, err := http.Get(tn.url + "/proxy")
		if err == nil {
			_, err = io.ReadAll(res.Body)
		}
		errc <- err
	}()
	req := tn.request(t, 1)
	tn.post(t, parcel(req.ID, 1, Frame{T: FrameResHead, Status: 200}, chunk("part")))
	tn.post(t, parcel(req.ID, 2, Frame{T: FrameResError, Code: "local_unreachable"}))
	select {
	case err := <-errc:
		if err == nil {
			t.Fatal("a broken response ended cleanly")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("no response")
	}
}

func TestTunnelLossStillDeliversACompleteResponse(t *testing.T) {
	c := testConn(t)
	st := c.openRequest(&Frame{ID: "a"}, nil)
	c.applyParcels([]upParcel{parcel("a", 1, Frame{T: FrameResHead, Status: 200}, chunk("all"), Frame{T: FrameResEnd})})
	c.cancel()
	rec := httptest.NewRecorder()
	serveStream(rec, httptest.NewRequest("GET", "/", nil), c, st)
	if rec.Code != 200 || rec.Body.String() != "all" {
		t.Fatalf("got %d %q", rec.Code, rec.Body.String())
	}
}

func TestBrowserLeavingCancelsOnTheNode(t *testing.T) {
	tn := newTunnel(t)
	nc := rawRequest(t, tn.url, "GET /proxy HTTP/1.1\r\nHost: x\r\n\r\n")
	req := tn.request(t, 1)
	nc.Close()
	tn.waitFrame(t, "cancel", func(f Frame) bool { return f.T == FrameCancel && f.ID == req.ID })
}
