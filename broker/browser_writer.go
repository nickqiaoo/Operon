package main

import (
	"context"
	"errors"
	"net/http"
	"os"
	"time"
)

// streamWriteTimeout is how long one slice of a response may take to leave for the
// browser (or one slice of a request body for the node). A phone that went to sleep,
// or whose network path died without a FIN, stops reading but keeps its connection:
// past this, its stream — and only its stream — is dropped. Chat turns keep running
// on the node and the client re-attaches.
var streamWriteTimeout = 30 * time.Second

// writeSlice is how much is written under one deadline, so a slow but live reader is
// judged on progress rather than on the size of what it was sent.
const writeSlice = 32 << 10

// browserWriter writes a tunneled response to the browser without ever blocking for
// longer than streamWriteTimeout per slice.
type browserWriter struct {
	w  http.ResponseWriter
	rc *http.ResponseController
}

func newBrowserWriter(w http.ResponseWriter) *browserWriter {
	return &browserWriter{w: w, rc: http.NewResponseController(w)}
}

func (b *browserWriter) write(p []byte) error {
	for len(p) > 0 {
		n := min(len(p), writeSlice)
		_ = b.rc.SetWriteDeadline(time.Now().Add(streamWriteTimeout))
		if _, err := b.w.Write(p[:n]); err != nil {
			return err
		}
		p = p[n:]
	}
	return nil
}

func (b *browserWriter) flush() error {
	_ = b.rc.SetWriteDeadline(time.Now().Add(streamWriteTimeout))
	return b.rc.Flush()
}

// clear lifts the deadline so it cannot hit a later request on the same connection.
func (b *browserWriter) clear() { _ = b.rc.SetWriteDeadline(time.Time{}) }

// writeFailure names why a write to the browser failed, counting the ones where it
// was still connected but had stopped reading.
func writeFailure(err error) string {
	if errors.Is(err, os.ErrDeadlineExceeded) || errors.Is(err, context.DeadlineExceeded) {
		stalledStreams.Inc()
		return "client_stalled"
	}
	return "client_disconnected"
}
