package main

import (
	"encoding/base64"
	"unicode/utf8"
)

// tunnelProtocol is the broker⇄node wire version. Both sides are released together
// and refuse any other: there is no negotiation.
const tunnelProtocol = 2

// Frame is the broker⇄node wire unit, discriminated by `t`. Downlink frames travel as
// SSE events, uplink frames inside parcels (upParcel). See docs/remote-tunnel/protocol.md.
//
// A single struct carries every frame type's fields with `omitempty`, rather than a
// tagged union per type; both sides implement the same table.
type Frame struct {
	T string `json:"t"`

	// --- lifecycle (welcome / ping) ---
	Protocol    int    `json:"protocol,omitempty"`
	NodeID      string `json:"nodeId,omitempty"`
	ConnID      string `json:"connId,omitempty"`
	SessionID   string `json:"sessionId,omitempty"`
	UserID      string `json:"userId,omitempty"`
	HeartbeatMs int    `json:"heartbeatMs,omitempty"`
	// Window is the flow-control window every stream starts with, in body bytes.
	Window int   `json:"window,omitempty"`
	TS     int64 `json:"ts,omitempty"`

	// --- request / response (req / res-head / res-chunk / res-end) ---
	ID      string              `json:"id,omitempty"`
	Method  string              `json:"method,omitempty"`
	Path    string              `json:"path,omitempty"`
	Query   string              `json:"query,omitempty"`
	Headers map[string][]string `json:"headers,omitempty"`
	Body    string              `json:"body,omitempty"`
	// BodyRef: the body is not in this frame; the node fetches it at GET /agent/body.
	BodyRef bool   `json:"bodyRef,omitempty"`
	Data    string `json:"data,omitempty"`
	Enc     string `json:"enc,omitempty"`
	Status  int    `json:"status,omitempty"`

	// --- flow control (window) ---
	Bytes int `json:"bytes,omitempty"`

	// --- errors / close ---
	Code    string `json:"code,omitempty"`
	Message string `json:"message,omitempty"`
	Reason  string `json:"reason,omitempty"`

	// --- WebSocket tunnel (ws-open / ws-ack / ws-msg / ws-close) ---
	// OK is a pointer so ws-ack can carry an explicit false. WSCode is the numeric
	// WS close status, distinct from the string Code. A message too large for one
	// frame is split: More marks every fragment but the last.
	OK     *bool `json:"ok,omitempty"`
	WSCode int   `json:"wsCode,omitempty"`
	Bin    bool  `json:"bin,omitempty"`
	More   bool  `json:"more,omitempty"`

	// stream ties a queued `req` to its stream so a request the browser abandoned
	// before the frame was written is never sent.
	stream *stream
}

// Frame type discriminators.
const (
	// broker → node
	FrameWelcome = "welcome"
	FramePing    = "ping"
	FrameReq     = "req"
	FrameCancel  = "cancel"
	FrameWindow  = "window"
	FrameClose   = "close"

	// node → broker
	FrameResHead  = "res-head"
	FrameResChunk = "res-chunk"
	FrameResEnd   = "res-end"
	FrameResError = "res-error"

	// WebSocket tunnel: a browser WS is a stream sharing the request id space.
	FrameWSOpen  = "ws-open"
	FrameWSAck   = "ws-ack"
	FrameWSMsg   = "ws-msg"
	FrameWSClose = "ws-close"
)

// upParcel is the frames of ONE stream sent under one of its sequence numbers.
type upParcel struct {
	ID     string  `json:"id"`
	Seq    uint64  `json:"seq"`
	Frames []Frame `json:"frames"`
}

// upRequest is the body of POST /agent/up: parcels of one or more streams. No parcels
// is the node's keepalive.
type upRequest struct {
	Parcels []upParcel `json:"parcels"`
}

// upResponse lists the streams the broker no longer serves, so the node can drop
// what it still holds for them.
type upResponse struct {
	Gone []string `json:"gone,omitempty"`
}

// encodeBytes serializes a byte payload for the wire: UTF-8 text passes through
// (enc omitted), anything else is base64 (enc="base64").
func encodeBytes(b []byte) (data string, enc string) {
	if utf8.Valid(b) {
		return string(b), ""
	}
	return base64.StdEncoding.EncodeToString(b), "base64"
}

// decodeData reverses encodeBytes for an inbound chunk/body.
func decodeData(data, enc string) []byte {
	if enc == "base64" {
		if b, err := base64.StdEncoding.DecodeString(data); err == nil {
			return b
		}
		return nil
	}
	return []byte(data)
}
