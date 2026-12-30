import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runMigrations } from './migrate.js'
import { SqliteStorage } from './sqlite.js'

const roots: string[] = []
const connections: Database.Database[] = []
afterEach(() => {
  for (const db of connections.splice(0)) if (db.open) db.close()
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function legacy() {
  const dir = mkdtempSync(join(tmpdir(), 'operon-inbox-'))
  roots.push(dir)
  const migrations = fileURLToPath(new URL('./migrations/', import.meta.url))
  for (const file of readdirSync(migrations)) {
    if (file.endsWith('.sql') && file < '0038') copyFileSync(join(migrations, file), join(dir, file))
  }
  const path = join(dir, 'app.db')
  const db = new Database(path)
  connections.push(db)
  db.pragma('journal_mode=WAL')
  runMigrations(db, { migrationsDir: dir })
  db.exec(`
    INSERT INTO agents(id,name,provider,model) VALUES(1,'Bee','fake','fake');
    INSERT INTO channels(id,project_id,name,human_last_read_id) VALUES(6,1,'main',1);
    INSERT INTO channel_members(channel_id,agent_id) VALUES(6,1);
    INSERT INTO chats(id,title,session_id) VALUES(7,'My history','session'),(12,'Job',NULL);
    INSERT INTO agent_bindings(id,agent_id,scope_kind,scope_key,active_chat_id,project_id,im_provider_instance_id)
      VALUES(12,1,'app','6',7,1,NULL),(7,1,'task','81',12,1,NULL),(90,1,'slack','C',NULL,NULL,23);
    INSERT INTO tasks(id,number,project_id,title,binding_id,assigned_agent_id) VALUES(81,1,1,'A',7,1);
    INSERT INTO channel_messages(id,channel_id,sender_type,sender_name,content,sender_binding_id)
      VALUES(1,6,'human','H','seen',NULL),(2,6,'human','H','pending',NULL),(3,6,'agent','Bee','self',12);
    INSERT INTO agent_message_cursors(agent_id,stream_kind,stream_key,last_read_id)
      VALUES(1,'app','6',1),(1,'mate','slack:C',9);
    INSERT INTO im_messages(recipient_agent_id,source,source_channel,source_ts,sender_kind,sender_name,sender_id,text)
      VALUES(1,'slack','C','ts','human','H','X','first');
  `)
  return { dir, db, path }
}

function open(path = ':memory:') {
  const storage = new SqliteStorage(path)
  connections.push(storage.getDatabase())
  return storage
}

describe('chat inbox upgrade', () => {
  it('preserves live identities despite colliding legacy ids, history, human reads and IM installation ownership', () => {
    const { dir, path, db } = legacy()
    runMigrations(db)
    runMigrations(db)
    const backups = readdirSync(dir).filter((n) => n.includes('pre-0038'))
    expect(backups).toHaveLength(1)
    // Open a standalone copy without the source database's WAL or SHM.
    const restoredPath = join(dir, 'restored.db')
    copyFileSync(join(dir, backups[0]), restoredPath)
    const restored = new Database(restoredPath)
    connections.push(restored)
    expect(restored.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(restored.prepare('SELECT active_chat_id FROM agent_bindings WHERE id=12').pluck().get()).toBe(7)
    expect(restored.prepare('SELECT content FROM channel_messages WHERE id=2').pluck().get()).toBe('pending')
    runMigrations(restored)
    expect(restored.prepare('SELECT execution_chat_id FROM tasks WHERE id=81').pluck().get()).toBe(12)
    expect(restored.prepare('SELECT event_key FROM agent_inbox WHERE recipient_chat_id=7').pluck().all()).toEqual([
      'stream/2',
    ])
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='agent_bindings'").get()).toBeUndefined()
    expect(db.prepare('SELECT human_last_read_id FROM channels').pluck().get()).toBe(1)
    db.close()
    const s = open(path)
    expect(s.findScopedChat('app', '6', 1)?.id).toBe(7)
    expect(s.getChatMeta(7)?.sessionId).toBe('session')
    expect(s.taskGet(81)?.executionChatId).toBe(12)
    expect(s.getUnreadChannelMessages(1, 6).map((m) => m.content)).toEqual(['pending'])
    const archive = s.getDatabase()
    expect(
      archive
        .prepare('SELECT last_read_id FROM legacy_im_cursors WHERE agent_id=1 AND stream_key=?')
        .pluck()
        .get('23/slack:C'),
    ).toBe(9)
    expect(() => archive.exec('UPDATE legacy_im_cursors SET last_read_id=10')).toThrow(/read-only/)
    expect(s.listIMMessages('slack', 'C', { providerInstanceId: 23 }).map((m) => m.text)).toEqual(['first'])
    expect(s.listIMMessages('slack', 'C', { providerInstanceId: 24 })).toEqual([])
    expect(s.findScopedChat('slack', 'C', 1, 23)).toBeNull()
  })

  it('detaches old channel and project checkouts without touching archived channels, workspaces or tasks', () => {
    const { dir, db, path } = legacy()
    const migrations = fileURLToPath(new URL('./migrations/', import.meta.url))
    for (const file of readdirSync(migrations)) {
      if (file.endsWith('.sql') && file < '0042') copyFileSync(join(migrations, file), join(dir, file))
    }
    runMigrations(db, { migrationsDir: dir })
    db.exec(`
      INSERT INTO workspaces(id,project_id,name,branch_name,worktree_path,created_at,updated_at) VALUES(50,1,'Bee (agent)','bee','/bee',1,1);
      INSERT INTO channels(id,project_id,name,archived_at) VALUES(9,1,'archive',123);
      INSERT INTO channels(id,project_id,name) VALUES(20,1,'removed');
      DELETE FROM channels WHERE id=20;
      UPDATE chats SET workspace_id=50 WHERE id IN (7,12);
      INSERT INTO chats(id,title,workspace_id,session_id) VALUES(301,'Project',50,'old');
      INSERT INTO coordinators VALUES(301,'project','example',1);
    `)
    runMigrations(db)
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
    db.close()
    const s = open(path)
    expect(s.getScopedChat(7)?.workspaceId).toBeNull()
    expect(s.getChatMeta(7)?.title).toBe('My history')
    expect(s.getChatMeta(7)?.sessionId).toBeUndefined()
    expect(s.getChatMeta(301)?.workspaceId).toBeUndefined()
    expect(s.getChatMeta(12)?.workspaceId).toBe(50)
    expect(s.getWorkspace(50)?.worktreePath).toBe('/bee')
    expect(s.listChannels(1, true).map((c) => c.id)).toEqual([9])
    expect(s.createChannel({ name: 'main' }).id).toBeGreaterThan(20)
    expect(s.listChannels(null)).toHaveLength(1)
    expect(() => s.createChannel({ name: 'main' })).toThrow()
  })

  it('adopts a development database that ran the replaced migrations and refuses a partial one', () => {
    const dev = (versions: string[]) => {
      const db = new Database(':memory:')
      connections.push(db)
      runMigrations(db)
      db.exec("DELETE FROM schema_migrations WHERE version='0038_projects_and_bots'")
      const insert = db.prepare("INSERT INTO schema_migrations(version,checksum,applied_at) VALUES(?,'old',1)")
      for (const v of versions) insert.run(v)
      return db
    }
    const replaced = [
      '0038_coordinators',
      '0039_thread_delivery',
      '0040_chat_inbox',
      '0041_inbox_upgrade',
      '0042_unified_delivery',
      '0043_im_connections',
      '0044_triggers',
      '0045_assistant_archive',
      '0046_trigger_queue_indexes',
      '0047_retire_assistant_archive',
      '0048_pull_watches',
      '0049_coordinator_chat_indexes',
    ]
    const full = dev(replaced)
    runMigrations(full)
    runMigrations(full)
    expect(
      full.prepare("SELECT count(*) FROM schema_migrations WHERE version='0038_projects_and_bots'").pluck().get(),
    ).toBe(1)
    expect(() => runMigrations(dev(replaced.slice(0, 10)))).toThrow(
      /missing 0048_pull_watches, 0049_coordinator_chat_indexes/,
    )
  })

  it('rolls back the entire cutover on ambiguous ownership, then permits a clean retry', () => {
    const { db } = legacy()
    db.exec('UPDATE agent_bindings SET active_chat_id=7 WHERE id=7')
    expect(() => runMigrations(db)).toThrow(/UNIQUE/)
    expect(db.prepare('SELECT count(*) FROM agent_bindings').pluck().get()).toBe(3)
    db.exec('UPDATE agent_bindings SET active_chat_id=12 WHERE id=7')
    runMigrations(db)
    expect(db.prepare('PRAGMA integrity_check').pluck().get()).toBe('ok')
  })
})

describe('chat-addressed stream', () => {
  function setup() {
    const s = open()
    const project = s.createProject({ name: 'P', rootPath: '/tmp/p' })
    const channel = s.createChannel({ name: 'channel', projectId: project.id })
    const agent = s.createAgent({ name: 'A', provider: 'fake', model: 'fake' })
    s.addMember(channel.id, agent.id)
    const post = (content: string) =>
      s.createMessage({ channelId: channel.id, senderType: 'human', senderName: 'Human', content })
    const current = () => s.findScopedChat('app', String(channel.id), agent.id)
    const unread = () => s.getUnreadChannelMessages(agent.id, channel.id).map((m) => m.content)
    return { s, channel, agent, post, current, unread }
  }

  it('returns the acting Bot on started channel chats in paged Focus history', () => {
    const { s, agent, post, current } = setup()
    post('please review')
    const id = current()!.id
    s.updateScopedChat(id, { firstStartedAt: Date.now() })
    const chats = s.listChatEntries({ tp: 'chat', limit: 10, excludeCoordinators: true })
    expect(chats.find((chat) => chat.id === id)?.botId).toBe(agent.id)
    expect(s.getChatMeta(id)?.botId).toBe(agent.id)
  })

  it('keeps the Bot of a local delegated chat after the turn stops', () => {
    const { s, agent } = setup()
    const id = s.createChat({
      tp: 'subagent',
      title: 'Review',
      updatedAt: 1,
      metadata: {
        externalAgent: { agentId: 'codex', botId: agent.id, parentChatId: 1, description: 'Review', model: 'default' },
      },
    })
    expect(s.getChatMeta(id)?.botId).toBe(agent.id)
    expect(s.listChatEntries({ tp: 'subagent' }).find((chat) => chat.id === id)?.botId).toBe(agent.id)
  })

  it('moves only unsent stream receipts on reset and isolates old claims, direct outcomes and re-joins', () => {
    const { s, channel, agent, post, current, unread } = setup()
    expect(current()).toBeNull()
    const msg = post('wait')
    const old = current()!.id
    const sent = post('sent')
    s.beginStream(old, [sent.id], 'sending')
    const db = s.getDatabase()
    db.prepare(
      `INSERT INTO agent_inbox(recipient_chat_id,event_key,policy,created_at,updated_at)
      VALUES(?,'result','interactive',1,1)`,
    ).run(old)
    const next = s.rotateChat(old, true)!
    expect(next).not.toBe(old)
    expect(s.getChatScope(old)?.closedAt).toBeTruthy()
    expect(s.getScopedChat(old)).toBeNull()
    expect(() => s.deleteChatEntry(old)).toThrow()
    expect(() => s.beginStream(old, [msg.id], 'late')).toThrow()
    s.finishStream(old, 'sending', [msg.id], true)
    expect(unread()).toEqual(['wait'])
    expect(db.prepare("SELECT state FROM agent_inbox WHERE event_key='result'").pluck().get()).toBe('cancelled')
    expect(s.rotateChat(old, true)).toBeNull()
    s.removeMember(channel.id, agent.id)
    post('away')
    s.addMember(channel.id, agent.id)
    post('back')
    expect(unread()).toEqual(['back'])
    expect(current()!.id).not.toBe(next)
  })

  it('allows out-of-order reads and never turns a reset command into a prompt', () => {
    const { s, post, current, unread } = setup()
    post('first')
    post('@A /reset')
    const later = post('second')
    s.settleStream(current()!.id, [later.id])
    expect(unread()).toEqual(['first'])
  })

  it('closes the previous execution on reassignment and preserves repeated attachment', () => {
    const { s, agent, channel } = setup()
    const task = s.taskCreate({ projectId: channel.projectId!, title: 'task', assignedAgentId: agent.id })
    const input = { scopeKind: 'task' as const, scopeKey: String(task.id), agentId: agent.id }
    const chat = s.ensureScopedChat(input)
    s.taskUpdate(task.id, { executionChatId: chat.id })
    expect(s.ensureScopedChat(input).id).toBe(chat.id)
    const other = s.createAgent({ name: 'B', provider: 'fake', model: 'fake' })
    s.taskUpdate(task.id, { assignedAgentId: other.id })
    expect(s.getScopedChat(chat.id)).toBeNull()
    expect(s.taskGet(task.id)?.executionChatId).toBeNull()
    s.taskUpdate(task.id, { assignedAgentId: agent.id })
    expect(s.ensureScopedChat(input).id).not.toBe(chat.id)
  })
})

it('retires unbound connections and the audit log while preserving Bot pairings', () => {
  const { dir, db } = legacy()
  const migration = '0038_projects_and_bots.sql'
  copyFileSync(fileURLToPath(new URL('./migrations/' + migration, import.meta.url)), join(dir, migration))
  runMigrations(db, { migrationsDir: dir })
  db.exec(`
    INSERT INTO im_providers(id,source,instance_id,agent_id,self_user_id,display_name,credentials_json,created_at,updated_at)
      VALUES(1,'slack','legacy',NULL,'','Slack (legacy)','{}',1,1),
            (2,'telegram','test',1,'21','Bot','{}',1,1);
    INSERT INTO im_pairings(provider_id,revision,confirmed) VALUES(2,'paired',1);
    INSERT INTO im_chat_selections VALUES('slack','1:dm:legacy',7,1,1),('telegram','2:dm:paired',7,1,1);
    INSERT INTO agent_audit_log(id,chat_id,tool,detail,decision,decision_source,icon,created_at)
      VALUES('entry',7,'read','','denied','human','file',1);
  `)
  runMigrations(db)
  runMigrations(db)
  expect(db.prepare('SELECT id FROM im_providers').pluck().all()).toEqual([2])
  expect(db.prepare('SELECT revision FROM im_pairings').pluck().all()).toEqual(['paired'])
  expect(db.prepare('SELECT external_id FROM im_chat_selections').pluck().all()).toEqual(['2:dm:paired'])
  expect(
    db.prepare("SELECT name FROM sqlite_master WHERE tbl_name IN ('agent_audit_log','legacy_im_selections')").all(),
  ).toEqual([])
  expect(() => db.exec('UPDATE im_providers SET agent_id=NULL')).toThrow('Bot required')
  expect(db.pragma('foreign_key_check')).toEqual([])
})
