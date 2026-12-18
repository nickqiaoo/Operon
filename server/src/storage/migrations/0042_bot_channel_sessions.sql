-- A channel may use a repository's board, but only an explicit worktree request creates a checkout.
ALTER TABLE channels ALTER COLUMN project_id DROP NOT NULL;
CREATE UNIQUE INDEX idx_channels_standalone_name ON channels(name) WHERE project_id IS NULL;

-- Do not resume a provider session in its old checkout. Preserve the transcript,
-- workspaces, Git branches and files, including any uncommitted changes.
UPDATE chats SET workspace_id = NULL, session_id = NULL
WHERE scope_kind IN ('app', 'thread') AND scope_closed_at IS NULL AND workspace_id IS NOT NULL;

ALTER TABLE channel_threads ADD COLUMN workspace_id INTEGER;

ALTER TABLE channel_threads ADD COLUMN separate_directory INTEGER NOT NULL DEFAULT 0;

-- Project repositories are already linked. Keep the conversation and links,
-- and start the next provider session in the project's own folder.
UPDATE chats SET workspace_id = NULL, session_id = NULL
WHERE workspace_id IS NOT NULL AND id IN (SELECT chat_id FROM coordinators WHERE owner_kind = 'project');
