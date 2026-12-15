package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"testing"
	"time"
)

func TestTriggerSignature(t *testing.T) {
	key := []byte("12345678123456781234567812345678")
	encoded := base64.StdEncoding.EncodeToString(key)
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(`evt1.123456.{"type":"alert"}`))
	sig := "v1,invalid v1," + base64.StdEncoding.EncodeToString(mac.Sum(nil))
	valid := func(id, body string, now int64) bool {
		return validTriggerSignature(encoded, id, "123456", sig, []byte(body), time.Unix(now, 0))
	}
	event := `{"type":"alert"}`
	if !valid("evt1", event, 123456) || valid("evt2", event, 123456) || valid("evt1", event+" ", 123456) || valid("evt1", event, 123757) || valid("evt1", event, 123155) {
		t.Fatal("signature must cover the original bytes, event id and a fresh timestamp")
	}
}
