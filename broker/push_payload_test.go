package main

import "testing"

func TestPushSenderArtwork(t *testing.T) {
	for _, icon := range []string{"ic_bot_0", "ic_bot_95", "ic_provider_openai", "ic_provider_claude"} {
		msg := PushMessage{Title: "Mira", Body: "The review is ready.", Icon: icon, ChatID: 12, NodeID: "air", SourceKey: "air:chat:12", Kind: "bot_message"}
		payload := msg.apnsPayload()
		aps := payload["aps"].(map[string]interface{})
		alert := aps["alert"].(map[string]string)
		if aps["mutable-content"] != 1 || payload["icon"] != icon || alert["title"] != "Mira" || alert["body"] != msg.Body || payload["chatId"] != int64(12) || payload["nodeId"] != "air" {
			t.Errorf("APNs notification lost sender or routing: %v", payload)
		}
		fcm := msg.fcmPayload("device")["message"].(map[string]interface{})
		android := fcm["android"].(map[string]interface{})
		data := fcm["data"].(map[string]string)
		if android["notification"].(map[string]string)["icon"] != icon || android["collapse_key"] != msg.SourceKey || fcm["notification"].(map[string]string)["title"] != "Mira" || data["chatId"] != "12" || data["nodeId"] != "air" {
			t.Errorf("Android notification lost sender or routing: %v", fcm)
		}
	}
}

func TestPushWithoutLocalArtwork(t *testing.T) {
	for _, icon := range []string{"", "ic_bot_96", "../../ic_bot_1", "https://invalid.test/", "ic_provider_../foo", "mipmap/ic_launcher"} {
		msg := PushMessage{Title: "Operon", Icon: icon}
		apns := msg.apnsPayload()
		fcm := msg.fcmPayload("device")["message"].(map[string]interface{})
		if apns["icon"] != nil || apns["aps"].(map[string]interface{})["mutable-content"] != nil || fcm["android"].(map[string]interface{})["notification"] != nil {
			t.Errorf("unexpected sender artwork for %q", icon)
		}
	}
}
