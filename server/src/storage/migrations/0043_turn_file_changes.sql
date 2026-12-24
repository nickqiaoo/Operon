-- What each turn changed, one row per file and tool call, so a rewind can take
-- back one conversation's edits when several share a directory.
CREATE TABLE IF NOT EXISTS turn_file_changes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id     INTEGER NOT NULL,
  message_uid TEXT NOT NULL,
  path        TEXT NOT NULL,
  before_blob TEXT,
  before_mode TEXT,
  after_blob  TEXT,
  after_mode  TEXT,
  -- Set when the change may not be this chat's: 'concurrent' or 'background'.
  doubt       TEXT,
  -- 'tool', or 'rewind' for what undoing (or redoing) wrote.
  source      TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_turn_file_changes_turn
ON turn_file_changes(chat_id, message_uid);

-- 1 when the turn's changes were recorded as they happened. Older turns only
-- have their start and end snapshots.
ALTER TABLE checkpoints ADD COLUMN tracked INTEGER;
