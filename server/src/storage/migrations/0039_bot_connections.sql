-- Only installations already assigned to a Bot can be retained.
DELETE FROM im_outbox WHERE connection_id IN (SELECT id FROM im_providers WHERE agent_id IS NULL);
DELETE FROM im_chat_selections WHERE external_id GLOB '*:legacy';
DROP TABLE IF EXISTS legacy_im_selections;
DELETE FROM im_providers WHERE agent_id IS NULL;
DELETE FROM kv WHERE key IN ('slack:bot_token','slack:app_token','slack:config','telegram:bot_token','telegram:config');

-- Keep existing foreign keys, pairing revisions and installation ids intact.
CREATE TRIGGER im_require_bot_insert BEFORE INSERT ON im_providers WHEN NEW.agent_id IS NULL
BEGIN SELECT RAISE(ABORT, 'Bot required'); END;
CREATE TRIGGER im_require_bot_update BEFORE UPDATE OF agent_id ON im_providers WHEN NEW.agent_id IS NULL
BEGIN SELECT RAISE(ABORT, 'Bot required'); END;
