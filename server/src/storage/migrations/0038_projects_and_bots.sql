-- Bots, logical projects, the per-Chat inbox, IM pairing and triggers.
-- Upgrades a 0037 database in one step: scoped agent bindings become Chats,
-- the retired personal Assistant is removed, IM tables are rebuilt per installation.

CREATE TABLE coordinators (
  chat_id INTEGER NOT NULL PRIMARY KEY CHECK (chat_id > 0),
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('assistant','project','bot')),
  owner_key TEXT NOT NULL CHECK (length(owner_key) > 0),
  created_at INTEGER NOT NULL,
  UNIQUE (owner_kind, owner_key),
  CHECK (owner_kind <> 'assistant' OR owner_key = 'self')
) WITHOUT ROWID;

CREATE TABLE logical_projects (
  id TEXT NOT NULL PRIMARY KEY,
  creation_hash TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  description TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  archived_at INTEGER,
  pull_policy TEXT
);
CREATE INDEX idx_logical_projects_list
  ON logical_projects(archived_at, updated_at DESC, id);

CREATE TABLE logical_project_links (
  project_node_id TEXT NOT NULL,
  logical_project_id TEXT NOT NULL,
  target_node_id TEXT NOT NULL,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('repository','chat','task','bot')),
  target_id INTEGER NOT NULL CHECK (target_id > 0),
  link_id TEXT NOT NULL UNIQUE,
  chat_origin TEXT CHECK (chat_origin IN ('manual','dispatched')),
  coordinator_chat_id INTEGER CHECK (coordinator_chat_id > 0),
  created_at INTEGER NOT NULL,
  delivery TEXT,
  CHECK ((target_kind = 'chat' AND chat_origin IS NOT NULL AND coordinator_chat_id IS NOT NULL)
      OR (target_kind <> 'chat' AND chat_origin IS NULL AND coordinator_chat_id IS NULL)),
  PRIMARY KEY (project_node_id, logical_project_id, target_kind, target_node_id, target_id)
) WITHOUT ROWID;
CREATE INDEX idx_logical_links_target
  ON logical_project_links(target_node_id, target_kind, target_id);
CREATE UNIQUE INDEX idx_logical_links_one_project_per_chat
  ON logical_project_links(target_node_id, target_id)
  WHERE target_kind = 'chat';

ALTER TABLE cronjobs ADD COLUMN coordinator_chat_id INTEGER;
CREATE INDEX idx_cronjobs_coordinator_chat
  ON cronjobs(coordinator_chat_id) WHERE coordinator_chat_id IS NOT NULL;

CREATE UNIQUE INDEX idx_bot_heartbeat_owner
  ON cronjobs(coordinator_chat_id) WHERE task_type = 'bot-heartbeat';

CREATE TABLE coordinator_operations (
  source_node_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('dispatch','send','stop','wake','schedule','revoke')),
  payload_hash TEXT NOT NULL,
  coordinator_node_id TEXT NOT NULL,
  coordinator_chat_id INTEGER NOT NULL CHECK (coordinator_chat_id > 0),
  target_node_id TEXT NOT NULL,
  target_chat_id INTEGER CHECK (target_chat_id > 0),
  request_id TEXT,
  invocation_key TEXT,
  state TEXT NOT NULL CHECK (state IN
    ('awaiting_confirmation','pending','claimed','accepted','done','failed','uncertain','cancelled')),
  payload TEXT,
  outcome TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (state <> 'awaiting_confirmation' OR kind = 'dispatch'),
  PRIMARY KEY (source_node_id, operation_id)
) WITHOUT ROWID;
CREATE UNIQUE INDEX idx_coordinator_ops_invocation
  ON coordinator_operations(source_node_id, invocation_key)
  WHERE invocation_key IS NOT NULL;
CREATE INDEX idx_coordinator_ops_target
  ON coordinator_operations(target_node_id, target_chat_id, created_at DESC);
CREATE INDEX idx_coordinator_ops_recover
  ON coordinator_operations(state, updated_at)
  WHERE state IN ('awaiting_confirmation','pending','claimed','accepted','uncertain');

-- A manual attachment can be acknowledged after the project machine restarts.
CREATE TABLE coordinator_link_ops (
  source_node_id TEXT NOT NULL,
  link_id TEXT NOT NULL,
  logical_project_id TEXT NOT NULL,
  coordinator_chat_id INTEGER NOT NULL,
  target_node_id TEXT NOT NULL,
  target_chat_id INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','failed')),
  PRIMARY KEY(source_node_id, link_id),
  UNIQUE(source_node_id, logical_project_id, target_node_id, target_chat_id)
) WITHOUT ROWID;

-- Keep the result of a create even if the user later unlinks or edits the card.
CREATE TABLE project_task_receipts (
  node_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  task_id INTEGER NOT NULL,
  PRIMARY KEY (node_id, operation_id)
) WITHOUT ROWID;

-- NULL keeps the stable id-based default for existing agents.
ALTER TABLE agents ADD COLUMN avatar_id TEXT;

-- A provider session is reusable only with the server-owned profile that created it.
ALTER TABLE chats ADD COLUMN coordinator_profile_hash TEXT;

-- The receiving database is the node boundary. Node ids on remote events are
-- also part of their event key. Stream rows reference the original body.
CREATE TABLE agent_inbox (
  id INTEGER PRIMARY KEY,
  recipient_node TEXT NOT NULL DEFAULT '',
  recipient_chat_id INTEGER NOT NULL,
  event_key TEXT NOT NULL,
  policy TEXT NOT NULL CHECK(policy IN ('stream','interactive','background','direct','task','im','trigger')),
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','claimed','accepted','done','failed','uncertain','cancelled')),
  message_id INTEGER,
  thread_root INTEGER,
  routed_as TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  payload TEXT,
  claim_id TEXT,
  send_started_at INTEGER,
  reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- Delivery timing is per recipient. A deferred post is an ordinary unread
  -- message when that session next starts a turn.
  defer_until_next_turn INTEGER NOT NULL DEFAULT 0,
  UNIQUE(recipient_node, recipient_chat_id, event_key),
  CHECK ((policy='stream')=(message_id IS NOT NULL))
);
CREATE INDEX inbox_pending ON agent_inbox(recipient_chat_id,policy,created_at,id) WHERE state='pending';
CREATE INDEX inbox_claim ON agent_inbox(claim_id) WHERE claim_id IS NOT NULL;
CREATE INDEX inbox_threads ON agent_inbox(thread_root) WHERE routed_as='ownerless';

CREATE UNIQUE INDEX inbox_im_event ON agent_inbox(event_key) WHERE policy='im';

ALTER TABLE chats ADD COLUMN actor_agent_id INTEGER;
ALTER TABLE chats ADD COLUMN scope_kind TEXT;
ALTER TABLE chats ADD COLUMN scope_key TEXT;
ALTER TABLE chats ADD COLUMN scope_closed_at INTEGER;
ALTER TABLE chats ADD COLUMN first_started_at INTEGER;
ALTER TABLE chats ADD COLUMN scope_status TEXT;
ALTER TABLE chats ADD COLUMN scope_data TEXT CHECK (
  (scope_kind IS NULL AND actor_agent_id IS NULL AND scope_key IS NULL)
  OR (scope_kind IS NOT NULL AND actor_agent_id IS NOT NULL AND scope_key IS NOT NULL AND json_valid(scope_data))
);
ALTER TABLE tasks ADD COLUMN execution_chat_id INTEGER;
ALTER TABLE channel_messages ADD COLUMN sender_chat_id INTEGER;
CREATE UNIQUE INDEX chats_current_scope ON chats(scope_kind,scope_key,actor_agent_id,
  COALESCE(json_extract(scope_data,'$.imProviderInstanceId'),0))
  WHERE scope_kind IS NOT NULL AND scope_closed_at IS NULL;
CREATE INDEX chats_actor ON chats(actor_agent_id,scope_kind) WHERE scope_closed_at IS NULL;

-- Only old live pointers are evidence of ownership. Never infer a scope
-- from a title, a workspace or an agent's display name.
CREATE TEMP TABLE old_scope (old_id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL UNIQUE);
INSERT INTO old_scope
SELECT b.id, CASE WHEN b.active_chat_id IS NULL THEN
 (SELECT max(coalesce((SELECT seq FROM sqlite_sequence WHERE name='chats'),0),coalesce(max(id),0)) FROM chats)
 + row_number() OVER (ORDER BY b.id)
 ELSE c.id END
FROM agent_bindings b LEFT JOIN chats c ON c.id=b.active_chat_id
WHERE b.active_chat_id IS NOT NULL OR b.scope_kind!='app' OR b.workspace_id IS NOT NULL OR b.metadata IS NOT NULL;

CREATE TEMP TABLE scope_check(ok INTEGER NOT NULL CHECK(ok=1));
INSERT INTO scope_check SELECT NOT EXISTS (
 SELECT 1 FROM tasks t LEFT JOIN agent_bindings b ON b.id=t.binding_id
 WHERE t.binding_id IS NOT NULL AND (b.id IS NULL OR b.scope_kind!='task' OR b.scope_key!=CAST(t.id AS TEXT))
);
INSERT INTO scope_check SELECT NOT EXISTS (
 SELECT 1 FROM old_scope s JOIN coordinators c ON c.chat_id=s.chat_id
);
INSERT INTO chats(id,title,workspace_id,updated_at)
SELECT s.chat_id,coalesce(b.scope_display_name,'Chat'),b.workspace_id,b.updated_at
FROM agent_bindings b JOIN old_scope s ON s.old_id=b.id WHERE b.active_chat_id IS NULL;
UPDATE chats AS c SET actor_agent_id=b.agent_id,scope_kind=b.scope_kind,scope_key=b.scope_key,
  scope_closed_at=CASE
    WHEN b.scope_kind='linear' THEN b.updated_at
    WHEN b.scope_kind='task' AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.binding_id=b.id) THEN b.updated_at
    WHEN b.scope_kind='app' AND NOT EXISTS (SELECT 1 FROM channel_members m
      WHERE m.agent_id=b.agent_id AND CAST(m.channel_id AS TEXT)=b.scope_key) THEN b.updated_at
    WHEN b.scope_kind='thread' AND NOT EXISTS (SELECT 1 FROM channel_threads t
      JOIN channel_members m ON m.channel_id=t.channel_id WHERE m.agent_id=b.agent_id
      AND CAST(t.root_message_id AS TEXT)=b.scope_key) THEN b.updated_at END,
  first_started_at=CASE WHEN b.active_chat_id IS NOT NULL THEN b.created_at END,
  workspace_id=coalesce(b.workspace_id,c.workspace_id),
  scope_status=CASE WHEN b.status='active' THEN 'idle' ELSE b.status END,
  scope_data=json_object('scopeDisplayName',b.scope_display_name,'channelKind',b.channel_kind,
     'projectId',b.project_id,'imProviderInstanceId',b.im_provider_instance_id,
     'agentSessionId',b.agent_session_id,'metadata',json(b.metadata),'createdAt',b.created_at)
FROM agent_bindings b JOIN old_scope s ON b.id=s.old_id WHERE c.id=s.chat_id;
UPDATE tasks SET execution_chat_id=(SELECT chat_id FROM old_scope WHERE old_id=binding_id)
 WHERE binding_id IS NOT NULL;
-- A legacy sender id could span several resets. Use it only to apply the
-- previous self-echo rule during import, never as proof of a specific Chat.
-- An old member may have unread messages but no runtime yet.
INSERT INTO chats(actor_agent_id,scope_kind,scope_key,title,scope_status,scope_data)
SELECT cm.agent_id,'app',CAST(cm.channel_id AS TEXT),'#'||ch.name,'offline',
 json_object('projectId',ch.project_id,'scopeDisplayName','#'||ch.name,'channelKind','channel')
FROM channel_members cm JOIN channels ch ON ch.id=cm.channel_id
WHERE NOT EXISTS (SELECT 1 FROM chats c WHERE c.scope_kind='app' AND c.scope_key=CAST(cm.channel_id AS TEXT)
 AND c.actor_agent_id=cm.agent_id AND c.scope_closed_at IS NULL)
AND EXISTS (SELECT 1 FROM channel_messages m WHERE m.channel_id=cm.channel_id AND m.sender_type!='system');
-- Keep actionable messages even when a long passive backlog is truncated.
WITH eligible AS (
 SELECT c.id dest,m.id mid,m.thread_root_id root,m.created_at ts,
 CASE WHEN c.scope_kind='thread' THEN 'thread' WHEN m.thread_root_id IS NULL THEN 'channel' ELSE 'ownerless' END route,
 CASE WHEN m.sender_type='human' OR instr(lower(m.content),'@'||lower(a.name))>0 THEN 1 ELSE 0 END important
 FROM chats c JOIN agents a ON a.id=c.actor_agent_id
 JOIN channel_members cm ON cm.agent_id=c.actor_agent_id
 JOIN channel_messages m ON m.channel_id=cm.channel_id
 LEFT JOIN channel_threads t ON t.root_message_id=m.thread_root_id
 LEFT JOIN agent_message_cursors u ON u.stream_kind=c.scope_kind AND u.agent_id=c.actor_agent_id AND u.stream_key=c.scope_key
 WHERE c.scope_closed_at IS NULL AND m.id>coalesce(u.last_read_id,0) AND m.sender_type!='system'
 AND ((c.scope_kind='app' AND c.scope_key=CAST(m.channel_id AS TEXT) AND t.owner_agent_id IS NULL)
 OR (c.scope_kind='thread' AND c.scope_key=CAST(m.thread_root_id AS TEXT)))
 AND NOT EXISTS (SELECT 1 FROM old_scope s WHERE s.old_id=m.sender_binding_id AND s.chat_id=c.id)
 AND NOT(m.sender_binding_id IS NULL AND m.sender_type='agent' AND m.sender_id IS c.actor_agent_id)
), ranked AS (
 SELECT *,row_number() OVER(PARTITION BY dest ORDER BY important DESC,mid DESC) AS pos FROM eligible
)
INSERT INTO agent_inbox(recipient_chat_id,event_key,policy,message_id,thread_root,routed_as,priority,created_at,updated_at)
SELECT dest,'stream/'||mid,'stream',mid,root,route,important,ts,ts FROM ranked WHERE important=1 OR pos<=30;
DELETE FROM agent_message_cursors WHERE stream_kind IN ('app','thread');
ALTER TABLE tasks DROP COLUMN binding_id;
ALTER TABLE channel_messages RENAME COLUMN sender_binding_id TO legacy_sender_id;
DROP TABLE old_scope;
DROP TABLE scope_check;
-- A channel id is local to a particular IM installation. Preserve native
-- message ids and the previous cursor only for the installation that owned it.
ALTER TABLE im_messages RENAME TO old_im_messages;
DROP INDEX idx_im_messages_lookup;
DROP INDEX idx_im_messages_thread;
DROP INDEX idx_im_messages_recipient;
CREATE TABLE IF NOT EXISTS "im_messages" (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_instance_id INTEGER NOT NULL DEFAULT 0,
  recipient_agent_id   INTEGER,                                -- NULL for legacy rows; required for new writes
  source               TEXT    NOT NULL,
  source_channel       TEXT    NOT NULL,
  source_ts            TEXT    NOT NULL,
  sender_kind          TEXT    NOT NULL
    CHECK (sender_kind IN ('human', 'external_bot', 'self_bot')),
  sender_id            TEXT    NOT NULL,
  sender_name          TEXT    NOT NULL,
  sender_agent_id      INTEGER,
  text                 TEXT    NOT NULL,
  thread_ref           TEXT,
  reply_to_ref         TEXT,
  attachments_json     TEXT,
  raw_json             TEXT,
  received_at          INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  -- New natural key: per-bot message_id is unique within (recipient, channel).
  -- Legacy rows have recipient_agent_id IS NULL — SQLite treats NULL as
  -- distinct so they won't be retroactively de-duped (and they won't be
  -- queryable through the new filter either; see deletion comment below).
  UNIQUE (recipient_agent_id, provider_instance_id, source, source_channel, source_ts)
);

CREATE INDEX IF NOT EXISTS idx_im_messages_lookup
ON im_messages(source, source_channel, id);

CREATE INDEX IF NOT EXISTS idx_im_messages_thread
ON im_messages(source, source_channel, thread_ref, id);

CREATE INDEX idx_im_messages_recipient ON im_messages(recipient_agent_id,provider_instance_id,source,source_channel,id);
INSERT INTO im_messages
SELECT m.id,coalesce(b.im_provider_instance_id,0),m.recipient_agent_id,m.source,m.source_channel,
 m.source_ts,m.sender_kind,m.sender_id,m.sender_name,m.sender_agent_id,m.text,m.thread_ref,m.reply_to_ref,
 m.attachments_json,m.raw_json,m.received_at
FROM old_im_messages m LEFT JOIN agent_bindings b ON b.scope_kind=m.source
 AND b.agent_id=m.recipient_agent_id AND b.scope_key=m.source_channel;
DROP TABLE old_im_messages;
UPDATE agent_message_cursors AS u SET stream_key=b.im_provider_instance_id||'/'||u.stream_key
 FROM agent_bindings b WHERE b.scope_kind IN ('slack','telegram') AND b.im_provider_instance_id IS NOT NULL
 AND u.stream_kind='mate' AND u.agent_id=b.agent_id AND u.stream_key=b.scope_kind||':'||b.scope_key;
DROP TABLE agent_bindings;

CREATE TRIGGER immutable_chat_scope BEFORE UPDATE OF scope_kind,scope_key,actor_agent_id ON chats
WHEN OLD.scope_kind IS NOT NULL AND (NEW.scope_kind IS NOT OLD.scope_kind
  OR NEW.scope_key IS NOT OLD.scope_key OR NEW.actor_agent_id IS NOT OLD.actor_agent_id)
BEGIN SELECT RAISE(ABORT,'Chat scope is immutable'); END;
-- Enforce the same scope constraints on the early schema without rewriting chats.
CREATE TRIGGER validate_chat_scope_insert BEFORE INSERT ON chats
WHEN NOT ((NEW.scope_kind IS NULL AND NEW.scope_key IS NULL AND NEW.actor_agent_id IS NULL)
 OR (NEW.scope_kind IS NOT NULL AND NEW.scope_key IS NOT NULL AND NEW.actor_agent_id IS NOT NULL
 AND coalesce(json_valid(NEW.scope_data),0)))
BEGIN SELECT RAISE(ABORT,'Invalid Chat scope'); END;
CREATE TRIGGER validate_chat_scope_update BEFORE UPDATE OF scope_kind,scope_key,actor_agent_id,scope_data ON chats
WHEN NOT ((NEW.scope_kind IS NULL AND NEW.scope_key IS NULL AND NEW.actor_agent_id IS NULL)
 OR (NEW.scope_kind IS NOT NULL AND NEW.scope_key IS NOT NULL AND NEW.actor_agent_id IS NOT NULL
 AND coalesce(json_valid(NEW.scope_data),0)))
BEGIN SELECT RAISE(ABORT,'Invalid Chat scope'); END;

-- Audit survives deletion of a conversation. Store no tool arguments or answers.
CREATE TABLE agent_audit_log (
  id TEXT PRIMARY KEY,
  coordinator_chat_id INTEGER,
  chat_id INTEGER NOT NULL,
  agent_id INTEGER,
  node_id TEXT,
  turn_id TEXT,
  approval_id TEXT,
  tool TEXT NOT NULL,
  detail TEXT NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('allowed_once','always_allowed','auto_allowed','denied')),
  decision_source TEXT NOT NULL,
  icon TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX audit_owner ON agent_audit_log(coordinator_chat_id, created_at DESC);
CREATE INDEX audit_chat ON agent_audit_log(chat_id, created_at DESC);
CREATE UNIQUE INDEX audit_response ON agent_audit_log(chat_id,turn_id,approval_id) WHERE approval_id IS NOT NULL;

-- Legacy interactive connections retain workspace access until explicitly paired. Never guess a target for an
-- old Interactive installation or re-run unattended work from Mate.
CREATE TABLE im_connections_v2 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  agent_id INTEGER,
  self_user_id TEXT NOT NULL,
  self_bot_id TEXT,
  display_name TEXT NOT NULL,
  credentials_json TEXT NOT NULL,
  config_json TEXT,
  enabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(source,instance_id),
  CHECK(enabled IN (0,1))
);
INSERT INTO im_connections_v2 SELECT id,source,instance_id,agent_id,self_user_id,self_bot_id,
 display_name,credentials_json,config_json,CASE WHEN mode='interactive' THEN enabled ELSE 0 END,created_at,updated_at FROM im_providers;
DROP TABLE im_providers;
ALTER TABLE im_connections_v2 RENAME TO im_providers;
CREATE INDEX idx_im_providers_agent ON im_providers(agent_id);
CREATE INDEX idx_im_providers_self ON im_providers(source,self_user_id);
CREATE TABLE im_pairings (
  provider_id INTEGER PRIMARY KEY REFERENCES im_providers(id) ON DELETE CASCADE,
  revision TEXT NOT NULL,
  digest TEXT, expires_at INTEGER, attempts INTEGER DEFAULT 0,
  sender_id TEXT, channel TEXT, display_name TEXT, confirmed INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE im_outbox (
  request_id TEXT PRIMARY KEY,
  connection_id INTEGER NOT NULL,
  revision TEXT NOT NULL,
  chat_id INTEGER NOT NULL,
  reply_to TEXT NOT NULL,
  payload TEXT,
  state TEXT NOT NULL CHECK(state IN ('pending','sending','done','cancelled','uncertain')),
  remote_id TEXT, updated_at INTEGER NOT NULL
);
CREATE INDEX im_outbox_ready ON im_outbox(connection_id,state);
ALTER TABLE agent_message_cursors RENAME TO legacy_im_cursors;
CREATE TRIGGER immutable_old_cursor BEFORE INSERT ON legacy_im_cursors
BEGIN SELECT RAISE(ABORT, 'Historical IM cursors are read-only'); END;
CREATE TRIGGER immutable_old_cursor_update BEFORE UPDATE ON legacy_im_cursors
BEGIN SELECT RAISE(ABORT, 'Historical IM cursors are read-only'); END;
CREATE TRIGGER immutable_old_cursor_delete BEFORE DELETE ON legacy_im_cursors
BEGIN SELECT RAISE(ABORT, 'Historical IM cursors are read-only'); END;
-- Legacy external ids weren't scoped by installation. New selections are
-- stored separately so they cannot resolve to an old unverified chat.
ALTER TABLE im_interactive_chats RENAME TO legacy_im_selections;
CREATE TABLE im_chat_selections (
 source TEXT NOT NULL, external_id TEXT NOT NULL, chat_id INTEGER NOT NULL,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(source,external_id)
);
UPDATE chats SET scope_closed_at=unixepoch()*1000,scope_status='offline'
 WHERE scope_kind IN ('slack','telegram') AND scope_closed_at IS NULL;
INSERT INTO im_chat_selections
 SELECT m.source,p.id||':'||m.external_id||':legacy',m.chat_id,m.created_at,m.updated_at
 FROM legacy_im_selections m JOIN im_providers p ON p.source=m.source AND p.agent_id IS NULL
 JOIN chats c ON c.id=m.chat_id AND c.scope_kind IS NULL
 WHERE NOT EXISTS (SELECT 1 FROM im_providers other
      WHERE other.source=m.source AND other.agent_id IS NULL AND other.id<>p.id);

-- The signing key stays on the broker. The logical target is never taken
-- from a webhook payload.
CREATE TABLE triggers (
  id TEXT PRIMARY KEY,
  coordinator_chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  public_id TEXT NOT NULL UNIQUE,
  revision INTEGER NOT NULL,
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  registration TEXT NOT NULL CHECK(registration IN ('local','pending','active')),
  config TEXT NOT NULL CHECK(json_valid(config)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  removed_at INTEGER
);
CREATE INDEX triggers_owner ON triggers(coordinator_chat_id,created_at);
CREATE TABLE trigger_runs (
  id TEXT PRIMARY KEY,
  trigger_id TEXT NOT NULL REFERENCES triggers(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  event_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  input TEXT,
  config_snapshot TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('queued','waiting_inbox','starting','running','succeeded','cancelled','failed','uncertain')),
  operation_id TEXT NOT NULL UNIQUE,
  child_chat_id INTEGER,
  request_id TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  reason TEXT,
  UNIQUE(trigger_id,event_id)
);
CREATE INDEX trigger_pending ON trigger_runs(state,created_at);
CREATE INDEX trigger_history ON trigger_runs(trigger_id,created_at DESC);
-- Exclude completed history from queue counts and dispatch checks.
CREATE INDEX trigger_queue_by_rule ON trigger_runs(trigger_id, created_at)
  WHERE state IN ('queued','waiting_inbox');
CREATE INDEX trigger_active_by_rule ON trigger_runs(trigger_id)
  WHERE state IN ('starting','running');

-- The retired personal Assistant was machine-wide. Nothing of it is replayed into a Bot.
DELETE FROM cronjob_runs WHERE cronjob_id IN (SELECT id FROM cronjobs WHERE task_type='assistant');
DELETE FROM cronjobs WHERE task_type='assistant';
DELETE FROM notifications WHERE kind IN ('assistant_message','assistant_approval');
DELETE FROM kv WHERE key IN ('assistant:session','assistant:session_id','assistant:session_started_at',
  'assistant:session_seed','assistant:worker_sessions','assistant:worker_runs','assistant:ui_locale');
DROP TABLE assistant_messages;
DROP TABLE assistant_activities;
DROP TABLE assistant_audit;
DROP TABLE assistant_runs;

-- Only the node holding the execution chat schedules reads. Deleting its
-- project link also removes the cursor and any per-PR override.
CREATE TABLE pull_watches (
  link_id TEXT NOT NULL REFERENCES logical_project_links(link_id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  policy TEXT,
  cursor TEXT,
  notice TEXT,
  next_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (link_id, url)
) WITHOUT ROWID;
CREATE INDEX idx_pull_watches_due ON pull_watches(next_at);

-- Coordinator lookups over delegated chats: a bot's work list (by bot or by
-- home chat), the bot deletion guard and restart recovery of private workers.
-- The expressions match the queries in storage/coordinators.ts and
-- storage/coordinator-wakes.ts exactly; SQLite uses an expression index only then.
CREATE INDEX IF NOT EXISTS idx_subagent_bot
  ON chats(json_extract(metadata,'$.externalAgent.botId')) WHERE tp='subagent';
CREATE INDEX IF NOT EXISTS idx_subagent_parent
  ON chats(json_extract(metadata,'$.externalAgent.parentChatId')) WHERE tp='subagent';
CREATE INDEX IF NOT EXISTS idx_subagent_worker_turn
  ON chats(json_extract(metadata,'$.externalAgent.worker'), json_extract(metadata,'$.externalAgent.lastTurn.status'))
  WHERE tp='subagent';
