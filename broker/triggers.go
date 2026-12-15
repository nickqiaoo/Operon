package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var endpointPattern = regexp.MustCompile("^[a-f0-9]{32}$")
var deliveryPattern = regexp.MustCompile("^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]{0,127}$")

func hookFailure(w http.ResponseWriter, status int) {
	writeJSON(w, status, map[string]string{"error": http.StatusText(status)})
}

// The node token determines the account and delivery node. Neither is caller input.
func (s *Server) handleTriggerRegistration(w http.ResponseWriter, r *http.Request) {
	c, err := s.requireNode(r)
	if err != nil {
		hookFailure(w, 401)
		return
	}
	if _, ok := s.delegationNode(c.Subject, c.NodeID); !ok {
		hookFailure(w, 403)
		return
	}
	if s.integrations == nil || s.integrations.sealer == nil {
		hookFailure(w, 503)
		return
	}
	id := r.PathValue("id")
	var cfg struct {
		Revision int64
		Enabled  bool
		Rotate   bool
	}
	if !endpointPattern.MatchString(id) || json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&cfg) != nil || cfg.Revision < 1 {
		hookFailure(w, 400)
		return
	}
	var secret, enc string
	if cfg.Rotate {
		key := make([]byte, 32)
		rand.Read(key)
		secret = base64.StdEncoding.EncodeToString(key)
		enc, err = s.integrations.sealer.seal(secret)
		if err != nil {
			hookFailure(w, 503)
			return
		}
	}
	// CAS prevents delayed admin requests from re-enabling a paused hook.
	res, err := s.store.db.Exec(`INSERT INTO trigger_endpoints (id,user_id,node_id,revision,enabled,secret_enc)
 VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO UPDATE SET
 revision=$4,enabled=$5,secret_enc=CASE WHEN $6='' THEN trigger_endpoints.secret_enc ELSE $6 END,
 prior_enc=CASE WHEN $6<>'' THEN trigger_endpoints.secret_enc END,
 prior_until=CASE WHEN $6<>'' THEN $7::bigint END
 WHERE trigger_endpoints.user_id=$2 AND trigger_endpoints.node_id=$3 AND (trigger_endpoints.revision<$4 OR
 (trigger_endpoints.revision=$4 AND NOT trigger_endpoints.enabled AND NOT $5 AND $6=''))`,
		id, c.Subject, c.NodeID, cfg.Revision, cfg.Enabled, enc, time.Now().Add(5*time.Minute).UnixMilli())
	if err != nil {
		hookFailure(w, 503)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		hookFailure(w, 409)
		return
	}
	response := map[string]string{}
	if secret != "" {
		response["secret"] = "whsec_" + secret
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, response)
}

func validTriggerSignature(key, event, ts, sig string, body []byte, now time.Time) bool {
	b, err := base64.StdEncoding.DecodeString(key)
	if err != nil || len(b) != 32 || !deliveryPattern.MatchString(event) || len(sig) > 1024 {
		return false
	}
	t, err := strconv.ParseInt(ts, 10, 64)
	if err != nil || t < now.Unix()-300 || t > now.Unix()+300 {
		return false
	}
	mac := hmac.New(sha256.New, b)
	mac.Write([]byte(event + "." + ts + "."))
	mac.Write(body)
	expected := "v1," + base64.StdEncoding.EncodeToString(mac.Sum(nil))
	for _, part := range strings.Fields(sig) {
		if hmac.Equal([]byte(part), []byte(expected)) {
			return true
		}
	}
	return false
}

func (s *Server) handleTrigger(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !endpointPattern.MatchString(id) {
		hookFailure(w, 404)
		return
	}
	if s.integrations == nil || s.integrations.sealer == nil {
		hookFailure(w, 503)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 65536))
	if err != nil {
		hookFailure(w, 413)
		return
	}
	tx, err := s.store.db.BeginTx(r.Context(), nil)
	if err != nil {
		hookFailure(w, 503)
		return
	}
	defer tx.Rollback()
	var key, prior, uid, nid string
	var enabled bool
	var revision int64
	now := time.Now()
	err = tx.QueryRow(`SELECT user_id,node_id,enabled,revision,secret_enc,COALESCE(CASE WHEN prior_until>$2 THEN prior_enc END,'')
 FROM trigger_endpoints WHERE id=$1 FOR UPDATE`, id, now.UnixMilli()).Scan(&uid, &nid, &enabled, &revision, &key, &prior)
	if err == sql.ErrNoRows {
		hookFailure(w, 404)
		return
	}
	if err != nil {
		hookFailure(w, 503)
		return
	}
	if !enabled {
		hookFailure(w, 410)
		return
	}
	event := r.Header.Get("webhook-id")
	valid := func(enc string) bool {
		plain, e := s.integrations.sealer.open(enc)
		return e == nil && validTriggerSignature(plain, event, r.Header.Get("webhook-timestamp"), r.Header.Get("webhook-signature"), body, now)
	}
	if !valid(key) && !valid(prior) {
		hookFailure(w, 401)
		return
	}
	if !json.Valid(body) || bytes.TrimSpace(body)[0] != '{' {
		hookFailure(w, 400)
		return
	}
	hash := sha256.Sum256(body)
	digest := hex.EncodeToString(hash[:])
	var receipt, state, previous string
	err = tx.QueryRow(`SELECT receipt,state,digest FROM trigger_queue WHERE endpoint=$1 AND event_id=$2`, id, event).Scan(&receipt, &state, &previous)
	if err == nil {
		if previous != digest {
			hookFailure(w, 409)
			return
		}
	} else if err == sql.ErrNoRows {
		receipt, state = newID(), "queued"
		enc, e := s.integrations.sealer.seal(string(body))
		if e != nil {
			hookFailure(w, 503)
			return
		}
		_, err = tx.Exec(`INSERT INTO trigger_queue(receipt,endpoint,event_id,revision,digest,body_enc,state,created,due)
  VALUES ($1,$2,$3,$4,$5,$6,'queued',$7,$7)`, receipt, id, event, revision, digest, enc, now.UnixMilli())
	}
	if err != nil || tx.Commit() != nil {
		hookFailure(w, 503)
		return
	}
	writeJSON(w, 202, map[string]string{"receiptId": receipt, "state": state})
	if conn, ok := s.reg.Get(uid, nid); ok && state == "queued" {
		go s.deliverTrigger(conn, receipt, uid, nid)
	}
}

// Lease instead of taking the row. A broker crash must never eat a delivery.
func (s *Server) deliverTrigger(conn *AgentConn, receipt, uid, nid string) {
	lease := newID()
	now := time.Now()
	var id, event, enc string
	var revision int64
	err := s.store.db.QueryRow(`UPDATE trigger_queue q SET due=$1,lease=$2 FROM trigger_endpoints e WHERE
 q.receipt=$3 AND q.state='queued' AND q.due<=$4 AND q.created>$5 AND q.endpoint=e.id AND e.enabled AND e.user_id=$6 AND e.node_id=$7 AND q.revision=e.revision
 RETURNING q.endpoint,q.event_id,q.body_enc,q.revision`, now.Add(time.Minute).UnixMilli(), lease, receipt, now.UnixMilli(), now.Add(-24*time.Hour).UnixMilli(), uid, nid).Scan(&id, &event, &enc, &revision)
	if err != nil {
		return
	}
	plain, err := s.integrations.sealer.open(enc)
	if err != nil {
		return
	}
	body, err := json.Marshal(map[string]any{"publicId": id, "eventId": event, "revision": revision, "input": json.RawMessage(plain)})
	if err != nil {
		return
	}
	frame := &Frame{ID: conn.nextID(), Method: http.MethodPost, Path: "/api/integrations/events/trigger", Headers: map[string][]string{"content-type": {"application/json"}, "x-operon-origin": {"webhook"}, "x-operon-webhook-delivery": {receipt}}}
	var pulled *pulledBody
	if len(body) > maxInlineBody {
		pulled = newPulledBody(bytes.NewReader(body), int64(len(body)))
	} else {
		frame.Body, frame.Enc = encodeBytes(body)
	}
	st := conn.openRequest(frame, pulled)
	defer conn.finish(st, "trigger done")
	timer := time.NewTimer(webhookAckTimeout)
	defer timer.Stop()
	for {
		ev, ok := st.next()
		if !ok {
			select {
			case <-st.notify:
				continue
			case <-timer.C:
				return
			case <-st.ctx.Done():
				return
			}
		}
		if ev.kind != evHead {
			return
		}
		code := ev.frame.Status
		if code >= 500 || code == 429 || code == 408 {
			return
		}
		outcome := "rejected"
		if code >= 200 && code < 300 {
			outcome = "delivered"
		}
		_, _ = s.store.db.Exec(`UPDATE trigger_queue SET state=$1,body_enc=NULL WHERE receipt=$2 AND lease=$3 AND state='queued'`, outcome, receipt, lease)
		return
	}
}

func (s *Server) drainTriggers() {
	if s.integrations.sealer == nil {
		return
	}
	now := time.Now()
	_, _ = s.store.db.Exec(`UPDATE trigger_queue q SET state='expired',body_enc=NULL FROM trigger_endpoints e WHERE q.endpoint=e.id AND q.state='queued' AND (q.created<$1 OR NOT e.enabled OR e.revision<>q.revision)`, now.Add(-24*time.Hour).UnixMilli())
	_, _ = s.store.db.Exec(`DELETE FROM trigger_queue WHERE created<$1`, now.Add(-7*24*time.Hour).UnixMilli())
	rows, err := s.store.db.Query(`SELECT q.receipt,e.user_id,e.node_id FROM trigger_queue q JOIN trigger_endpoints e ON e.id=q.endpoint WHERE q.state='queued' AND q.due<=$1 ORDER BY q.due`, now.UnixMilli())
	if err != nil {
		return
	}
	defer rows.Close()
	for count := 0; count < 32 && rows.Next(); {
		var receipt, uid, nid string
		if rows.Scan(&receipt, &uid, &nid) != nil {
			return
		}
		if conn, ok := s.reg.Get(uid, nid); ok {
			count++
			go s.deliverTrigger(conn, receipt, uid, nid)
		}
	}
}
