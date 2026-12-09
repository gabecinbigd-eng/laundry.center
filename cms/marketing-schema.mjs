export function migrateMarketing(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cms_migrations(version INTEGER PRIMARY KEY, applied_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS contact_imports(id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(slug), actor TEXT NOT NULL,
      data TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS contact_properties(project TEXT NOT NULL, owner INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('tag','list','field')), name TEXT NOT NULL,value TEXT NOT NULL,
      PRIMARY KEY(project,owner,kind,name), FOREIGN KEY(project,owner) REFERENCES owners(project,id));
    CREATE TABLE IF NOT EXISTS audience_segments(id INTEGER PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(slug),
      name TEXT NOT NULL,rules TEXT NOT NULL, UNIQUE(project,name),UNIQUE(project,id));
    CREATE TABLE IF NOT EXISTS lead_forms(id INTEGER PRIMARY KEY,project TEXT NOT NULL,slug TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('service','consultation','acquisition')), title TEXT NOT NULL, intro TEXT NOT NULL,
      center INTEGER NOT NULL, embed_origin TEXT, published INTEGER NOT NULL DEFAULT 0,
      UNIQUE(project,slug),UNIQUE(project,id),FOREIGN KEY(project,center) REFERENCES centers(project,id));
    CREATE TABLE IF NOT EXISTS inquiries(id INTEGER PRIMARY KEY,project TEXT NOT NULL, form INTEGER NOT NULL, center INTEGER NOT NULL,
      owner INTEGER NOT NULL, message TEXT NOT NULL, source TEXT NOT NULL, consent INTEGER NOT NULL, submitted_at TEXT NOT NULL,
      fingerprint TEXT NOT NULL, UNIQUE(project,form,fingerprint),
      FOREIGN KEY(project,form) REFERENCES lead_forms(project,id), FOREIGN KEY(project,center) REFERENCES centers(project,id),
      FOREIGN KEY(project,owner) REFERENCES owners(project,id));
    CREATE TABLE IF NOT EXISTS consent_log(id INTEGER PRIMARY KEY,project TEXT NOT NULL,owner INTEGER NOT NULL,
      decision TEXT NOT NULL,source TEXT NOT NULL, recorded_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(project,owner) REFERENCES owners(project,id));
    CREATE TABLE IF NOT EXISTS message_templates(id INTEGER PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(slug),
      name TEXT NOT NULL, subject TEXT NOT NULL,body TEXT NOT NULL,UNIQUE(project,id));
    CREATE TABLE IF NOT EXISTS campaigns(id INTEGER PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(slug),name TEXT NOT NULL,
      segment INTEGER NOT NULL, template INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'draft', due_at TEXT, timezone TEXT,
      UNIQUE(project,id),FOREIGN KEY(project,segment) REFERENCES audience_segments(project,id),
      FOREIGN KEY(project,template) REFERENCES message_templates(project,id));
    CREATE TABLE IF NOT EXISTS automation_definitions(id INTEGER PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(slug),
      name TEXT NOT NULL, version INTEGER NOT NULL, trigger TEXT NOT NULL, match_value TEXT NOT NULL, steps TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 0,UNIQUE(project,name,version),UNIQUE(project,id));
    CREATE TABLE IF NOT EXISTS automation_events(id INTEGER PRIMARY KEY,project TEXT NOT NULL,owner INTEGER NOT NULL,
      center INTEGER,event TEXT NOT NULL,value TEXT NOT NULL, created_at TEXT NOT NULL,
      UNIQUE(project,id),FOREIGN KEY(project,owner) REFERENCES owners(project,id),
      FOREIGN KEY(project,center) REFERENCES centers(project,id));
    CREATE TABLE IF NOT EXISTS automation_enrollments(id INTEGER PRIMARY KEY,project TEXT NOT NULL,definition INTEGER NOT NULL,
      event INTEGER NOT NULL,owner INTEGER NOT NULL, center INTEGER, state TEXT NOT NULL DEFAULT 'running',
      cursor INTEGER NOT NULL DEFAULT 0, due_at TEXT NOT NULL, trace TEXT NOT NULL DEFAULT '[]',UNIQUE(project,id),
      UNIQUE(project,definition,event),FOREIGN KEY(project,definition) REFERENCES automation_definitions(project,id),
      FOREIGN KEY(project,event) REFERENCES automation_events(project,id),FOREIGN KEY(project,owner) REFERENCES owners(project,id),
      FOREIGN KEY(project,center) REFERENCES centers(project,id));
    CREATE TABLE IF NOT EXISTS marketing_mail(id INTEGER PRIMARY KEY,project TEXT NOT NULL,owner INTEGER NOT NULL,
      center INTEGER,campaign INTEGER,enrollment INTEGER,send_key TEXT NOT NULL, due_at TEXT NOT NULL,
      recipient TEXT NOT NULL, subject TEXT NOT NULL,body TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'queued',
      message_id TEXT UNIQUE, mode TEXT NOT NULL DEFAULT 'live', UNIQUE(project,id),UNIQUE(project,send_key),
      FOREIGN KEY(project,owner) REFERENCES owners(project,id), FOREIGN KEY(project,center) REFERENCES centers(project,id),
      FOREIGN KEY(project,campaign) REFERENCES campaigns(project,id),FOREIGN KEY(project,enrollment) REFERENCES automation_enrollments(project,id));
    CREATE TABLE IF NOT EXISTS marketing_unsubscribe_links(token_hash TEXT PRIMARY KEY REFERENCES opt_out(token_hash),
      project TEXT NOT NULL,mail INTEGER NOT NULL,FOREIGN KEY(project,mail) REFERENCES marketing_mail(project,id));
    CREATE TABLE IF NOT EXISTS mail_events(id INTEGER PRIMARY KEY, project TEXT NOT NULL, mail INTEGER NOT NULL,
      kind TEXT NOT NULL, source TEXT NOT NULL,event_key TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(project,source,event_key), FOREIGN KEY(project,mail) REFERENCES marketing_mail(project,id));
    CREATE INDEX IF NOT EXISTS marketing_mail_due ON marketing_mail(mode,state,due_at);
    CREATE INDEX IF NOT EXISTS automations_due ON automation_enrollments(state,due_at);
    CREATE TABLE IF NOT EXISTS deal_assignments(project TEXT NOT NULL, center INTEGER NOT NULL,kind TEXT NOT NULL,
      assignee TEXT NOT NULL,PRIMARY KEY(project,center,kind),FOREIGN KEY(project,center,kind) REFERENCES opportunities(project,center,kind),
      FOREIGN KEY(project,assignee) REFERENCES memberships(project,email));
    CREATE TABLE IF NOT EXISTS deal_stage_history(id INTEGER PRIMARY KEY, project TEXT NOT NULL,center INTEGER NOT NULL,kind TEXT NOT NULL,
      previous TEXT,stage TEXT NOT NULL, actor TEXT NOT NULL, changed_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(project,center,kind) REFERENCES opportunities(project,center,kind));
    CREATE TABLE IF NOT EXISTS followup_tasks(id INTEGER PRIMARY KEY,project TEXT NOT NULL,center INTEGER,owner INTEGER,
      kind TEXT,assignee TEXT, title TEXT NOT NULL, due_at TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY(project) REFERENCES projects(slug), FOREIGN KEY(project,center) REFERENCES centers(project,id),
      FOREIGN KEY(project,owner) REFERENCES owners(project,id), FOREIGN KEY(project,assignee) REFERENCES memberships(project,email));
    INSERT OR IGNORE INTO cms_migrations(version) VALUES(1);
  `);
}
