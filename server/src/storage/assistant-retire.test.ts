import Database from 'better-sqlite3'
import { mkdtempSync, copyFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { runMigrations } from './migrate.js'

it('removes the retired Assistant without touching ordinary schedules, notifications or settings', () => {
  const dir = mkdtempSync(join(tmpdir(), 'operon-assistant-'))
  const migrations = fileURLToPath(new URL('./migrations/', import.meta.url))
  const db = new Database(join(dir, 'app.db'))
  try {
    for (const file of readdirSync(migrations)) {
      if (file.endsWith('.sql') && file < '0038') copyFileSync(join(migrations, file), join(dir, file))
    }
    runMigrations(db, { migrationsDir: dir })
    db.exec(`
      INSERT INTO assistant_activities(id, task_id, title, summary, status, steps, started_at) VALUES('a','task','Task','s','waiting','[]',20);
      INSERT INTO assistant_messages(id, role, text, created_at, activity_id) VALUES ('m','user','question',10,'a');
      INSERT INTO assistant_runs(id,schedule_id,outcome,note,created_at) VALUES('r',1,'silent','ok',12);
      INSERT INTO assistant_audit(id,title,detail,icon,decision,args,created_at) VALUES('1','Consent','d','app','denied','{}',15);
      INSERT INTO cronjobs(id,name,enabled,task_type,provider_id,prompt,schedule_type,created_at,updated_at,next_run_at)
        VALUES (1,'Heartbeat',1,'assistant','p','check','daily',10,11,12),
               (2,'Normal',1,'chat','p','check','daily',10,11,12);
      INSERT INTO chats(id,title) VALUES(5,'Run'),(6,'Run');
      INSERT INTO cronjob_runs(id,chat_id,cronjob_id,timestamp,title,status) VALUES(1,5,1,1,'x','success'),(2,6,2,1,'y','success');
      INSERT INTO notifications(id,kind,severity,title,body,source_key,created_at,updated_at)
        VALUES(1,'assistant_message','info','a','b','k1',1,1),(2,'task_done','info','a','b','k2',1,1);
      INSERT INTO kv(key,value) VALUES('assistant:session','x'),('other','y');
    `)
    runMigrations(db)
    runMigrations(db)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'assistant_%'").all()).toEqual(
      [],
    )
    expect(db.prepare('SELECT id, enabled, next_run_at FROM cronjobs').all()).toEqual([
      { id: 2, enabled: 1, next_run_at: 12 },
    ])
    expect(db.prepare('SELECT cronjob_id FROM cronjob_runs').pluck().all()).toEqual([2])
    expect(db.prepare('SELECT kind FROM notifications').pluck().all()).toEqual(['task_done'])
    expect(db.prepare('SELECT key FROM kv').pluck().all()).toEqual(['other'])
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
