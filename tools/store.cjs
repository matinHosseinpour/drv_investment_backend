const Database=require('better-sqlite3');
const {mkdirSync}=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');
function openStore(directory){mkdirSync(directory,{recursive:true,mode:0o700});const db=new Database(path.join(directory,'gold.sqlite'));db.pragma('journal_mode = WAL');db.pragma('foreign_keys = ON');db.pragma('busy_timeout = 5000');db.exec(`
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,username TEXT NOT NULL COLLATE NOCASE UNIQUE,email TEXT UNIQUE,name TEXT NOT NULL,password TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('admin','user')),created_at TEXT NOT NULL,disabled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires_at TEXT NOT NULL,id TEXT UNIQUE,created_at TEXT,last_seen_at TEXT,device TEXT,television_until TEXT);
CREATE TABLE IF NOT EXISTS invites(hash TEXT PRIMARY KEY,expires_at TEXT NOT NULL,used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS attempts(key TEXT PRIMARY KEY,count INTEGER NOT NULL,until_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS snapshots(id TEXT PRIMARY KEY,dataset_path TEXT NOT NULL,default_path TEXT,created_at TEXT NOT NULL,status TEXT NOT NULL,summary TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS refreshes(id TEXT PRIMARY KEY,started_at TEXT NOT NULL,finished_at TEXT,status TEXT NOT NULL,next_at TEXT NOT NULL,result TEXT);
CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),snapshot_id TEXT NOT NULL,type TEXT NOT NULL,status TEXT NOT NULL,progress TEXT,result_path TEXT,error TEXT,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS leases(key TEXT PRIMARY KEY,owner TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,actor_id TEXT,target_id TEXT,action TEXT NOT NULL,created_at TEXT NOT NULL,details TEXT NOT NULL);
`);
// Published releases and private, permission-checked mobile screenshots.
db.exec(`CREATE TABLE IF NOT EXISTS software_releases(id TEXT PRIMARY KEY,version TEXT NOT NULL UNIQUE,published_at TEXT NOT NULL,front_commit TEXT NOT NULL,backend_commit TEXT NOT NULL,digest TEXT NOT NULL,payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS release_images(release_id TEXT NOT NULL REFERENCES software_releases(id),id TEXT NOT NULL,target TEXT NOT NULL,sha256 TEXT NOT NULL,data BLOB NOT NULL,PRIMARY KEY(release_id,id));`);
// Rebuild the legacy email-only table without changing user IDs or password hashes.
const columns=db.prepare('PRAGMA table_info(users)').all();
if(!columns.some(c=>c.name==='username')||columns.find(c=>c.name==='email').notnull){
 db.pragma('foreign_keys = OFF');
 try{db.transaction(()=>{
  const users=db.prepare('SELECT * FROM users ORDER BY created_at,id').all(),used=new Set();
  db.exec('CREATE TABLE users_migrated(id TEXT PRIMARY KEY,username TEXT NOT NULL COLLATE NOCASE UNIQUE,email TEXT UNIQUE,name TEXT NOT NULL,password TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN (\'admin\',\'user\')),created_at TEXT NOT NULL,disabled INTEGER NOT NULL DEFAULT 0)');
  const insert=db.prepare('INSERT INTO users_migrated VALUES(?,?,?,?,?,?,?,?)');
  for(const u of users){const stem=(u.username||u.email?.split('@')[0]||'user').toLowerCase().replace(/[^a-z0-9._-]/g,'').slice(0,30)||'user';let username=stem.length>=3?stem:'user_'+stem,n=1;while(used.has(username))username=stem+'_'+(++n);used.add(username);insert.run(u.id,username,u.email||null,u.name,u.password,u.role,u.created_at,u.disabled);}
  db.exec('DROP TABLE users; ALTER TABLE users_migrated RENAME TO users');
  if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('User migration integrity failed');
 })();}finally{db.pragma('foreign_keys = ON');}
}
// Additive migrations preserve existing accounts, password hashes and sessions.
if(!db.prepare('PRAGMA table_info(jobs)').all().some(c=>c.name==='display_only'))db.exec('ALTER TABLE jobs ADD COLUMN display_only INTEGER NOT NULL DEFAULT 0');
if(!db.prepare('PRAGMA table_info(users)').all().some(c=>c.name==='mobile'))db.exec('ALTER TABLE users ADD COLUMN mobile TEXT');
const sessionColumns=new Set(db.prepare('PRAGMA table_info(sessions)').all().map(c=>c.name));
for(const column of ['id','created_at','last_seen_at','device','television_until','device_info'])if(!sessionColumns.has(column))db.exec('ALTER TABLE sessions ADD COLUMN '+column+' TEXT');
for(const [name,type] of [['actor_session_hash','TEXT REFERENCES sessions(hash) ON DELETE CASCADE'],['panel_mode',"TEXT CHECK(panel_mode IN ('read','write'))"]])if(!sessionColumns.has(name))db.exec('ALTER TABLE sessions ADD COLUMN '+name+' '+type);
db.exec('CREATE INDEX IF NOT EXISTS sessions_actor ON sessions(actor_session_hash)');
const updateId=db.prepare('UPDATE sessions SET id=? WHERE hash=?');
for(const row of db.prepare('SELECT hash FROM sessions WHERE id IS NULL').all())updateId.run(crypto.randomUUID(),row.hash);
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS sessions_id ON sessions(id); CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id); PRAGMA user_version = 2');
db.exec(`
CREATE TABLE IF NOT EXISTS chat_threads(id TEXT PRIMARY KEY,user_id TEXT NOT NULL UNIQUE REFERENCES users(id),created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chat_messages(id INTEGER PRIMARY KEY AUTOINCREMENT,thread_id TEXT NOT NULL REFERENCES chat_threads(id),author_id TEXT NOT NULL REFERENCES users(id),author_role TEXT NOT NULL,text TEXT NOT NULL,context TEXT,client_id TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(author_id,client_id));
CREATE TABLE IF NOT EXISTS chat_attachments(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL REFERENCES users(id),message_id INTEGER REFERENCES chat_messages(id),kind TEXT NOT NULL,mime TEXT NOT NULL,bytes INTEGER NOT NULL,data BLOB NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chat_reads(thread_id TEXT NOT NULL REFERENCES chat_threads(id),user_id TEXT NOT NULL REFERENCES users(id),last_id INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(thread_id,user_id));
CREATE INDEX IF NOT EXISTS chat_messages_thread ON chat_messages(thread_id,id);
CREATE INDEX IF NOT EXISTS chat_attachments_message ON chat_attachments(message_id);
CREATE INDEX IF NOT EXISTS chat_attachments_owner ON chat_attachments(owner_id);
`);
// Preserve support IDs and attachments while allowing multiple direct/group conversations.
if(!db.prepare('PRAGMA table_info(chat_threads)').all().some(c=>c.name==='kind')){
 db.pragma('foreign_keys = OFF');
 try{db.transaction(()=>{
  db.exec(`CREATE TABLE chat_threads_next(id TEXT PRIMARY KEY,user_id TEXT UNIQUE REFERENCES users(id),created_at TEXT NOT NULL,updated_at TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'support' CHECK(kind IN ('support','direct','group')),title TEXT NOT NULL DEFAULT '',description TEXT NOT NULL DEFAULT '',creator_id TEXT REFERENCES users(id),pair_key TEXT UNIQUE,admins_only INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 1);
  INSERT INTO chat_threads_next(id,user_id,created_at,updated_at) SELECT id,user_id,created_at,updated_at FROM chat_threads;
  DROP TABLE chat_threads; ALTER TABLE chat_threads_next RENAME TO chat_threads;`);
  if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Chat migration integrity failed');
 })();}finally{db.pragma('foreign_keys = ON');}
}
if(!db.prepare('PRAGMA table_info(chat_threads)').all().some(c=>c.name==='chart_key'))
 db.exec("ALTER TABLE chat_threads ADD COLUMN chart_key TEXT CHECK(chart_key IS NULL OR kind='group')");
db.exec('CREATE INDEX IF NOT EXISTS chat_chart_key ON chat_threads(chart_key,updated_at) WHERE chart_key IS NOT NULL');
const messageColumns=new Set(db.prepare('PRAGMA table_info(chat_messages)').all().map(c=>c.name));
for(const [name,type] of [['reply_to','INTEGER REFERENCES chat_messages(id)'],['edited_at','TEXT'],['deleted_at','TEXT'],['forwarded','INTEGER NOT NULL DEFAULT 0']])if(!messageColumns.has(name))db.exec('ALTER TABLE chat_messages ADD COLUMN '+name+' '+type);
if(!db.prepare('PRAGMA table_info(chat_attachments)').all().some(c=>c.name==='filename'))db.exec("ALTER TABLE chat_attachments ADD COLUMN filename TEXT NOT NULL DEFAULT ''");
db.exec(`
CREATE TABLE IF NOT EXISTS chat_members(thread_id TEXT NOT NULL REFERENCES chat_threads(id),user_id TEXT NOT NULL REFERENCES users(id),role TEXT NOT NULL CHECK(role IN ('owner','admin','member')),joined_at TEXT NOT NULL,PRIMARY KEY(thread_id,user_id));
CREATE INDEX IF NOT EXISTS chat_members_user ON chat_members(user_id,thread_id);
CREATE TABLE IF NOT EXISTS chat_chart_defaults(
 user_id TEXT NOT NULL,chart_key TEXT NOT NULL,thread_id TEXT NOT NULL,
 PRIMARY KEY(user_id,chart_key),FOREIGN KEY(thread_id,user_id) REFERENCES chat_members(thread_id,user_id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS chat_preferences(thread_id TEXT NOT NULL REFERENCES chat_threads(id),user_id TEXT NOT NULL REFERENCES users(id),archived INTEGER NOT NULL DEFAULT 0,pinned INTEGER NOT NULL DEFAULT 0,muted INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(thread_id,user_id));
CREATE TABLE IF NOT EXISTS chat_list_flags(
 thread_id TEXT NOT NULL REFERENCES chat_threads(id),user_id TEXT NOT NULL REFERENCES users(id),
 favorite INTEGER NOT NULL DEFAULT 0,manual_unread INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(thread_id,user_id));
CREATE TABLE IF NOT EXISTS chat_pins(
 message_id INTEGER PRIMARY KEY REFERENCES chat_messages(id),expires_at INTEGER NOT NULL,pinned_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS chat_polls(
 message_id INTEGER PRIMARY KEY REFERENCES chat_messages(id),options TEXT NOT NULL,multiple INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS chat_votes(
 message_id INTEGER NOT NULL REFERENCES chat_polls(message_id),user_id TEXT NOT NULL REFERENCES users(id),option_index INTEGER NOT NULL,
 PRIMARY KEY(message_id,user_id,option_index));
CREATE TABLE IF NOT EXISTS chat_reactions(message_id INTEGER NOT NULL REFERENCES chat_messages(id),user_id TEXT NOT NULL REFERENCES users(id),emoji TEXT NOT NULL,PRIMARY KEY(message_id,user_id));
CREATE TABLE IF NOT EXISTS chat_hidden(message_id INTEGER NOT NULL REFERENCES chat_messages(id),user_id TEXT NOT NULL REFERENCES users(id),PRIMARY KEY(message_id,user_id));
CREATE TABLE IF NOT EXISTS chat_stars(message_id INTEGER NOT NULL REFERENCES chat_messages(id),user_id TEXT NOT NULL REFERENCES users(id),PRIMARY KEY(message_id,user_id));
CREATE TABLE IF NOT EXISTS chat_blocks(user_id TEXT NOT NULL REFERENCES users(id),blocked_id TEXT NOT NULL REFERENCES users(id),PRIMARY KEY(user_id,blocked_id));
`);
db.exec(`
CREATE TABLE IF NOT EXISTS forecast_issues(
 id TEXT PRIMARY KEY,scope TEXT NOT NULL,snapshot_id TEXT NOT NULL REFERENCES snapshots(id),selection_key TEXT NOT NULL,
 issued_at TEXT NOT NULL,issued_day TEXT NOT NULL,calculated_at TEXT NOT NULL,origin_date TEXT NOT NULL,
 model_id TEXT NOT NULL,feature_ids TEXT NOT NULL,exclude_flagged INTEGER NOT NULL,fingerprint TEXT NOT NULL,
 source_as_of_date TEXT,origin_gold REAL,origin_basis TEXT NOT NULL,input_audit TEXT NOT NULL,
 archived_at TEXT NOT NULL,provenance TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS forecast_values(
 issue_id TEXT NOT NULL REFERENCES forecast_issues(id),target_date TEXT NOT NULL,horizon_days INTEGER NOT NULL,
 price REAL,lower_value REAL,upper_value REAL,calibration_samples INTEGER NOT NULL,training_cutoff TEXT,max_training_target TEXT,reason TEXT,
 PRIMARY KEY(issue_id,target_date)
);
CREATE INDEX IF NOT EXISTS forecast_issues_selection ON forecast_issues(selection_key,scope,issued_at,id);
CREATE INDEX IF NOT EXISTS forecast_values_target ON forecast_values(target_date,issue_id);
`);
if(!db.prepare('PRAGMA table_info(invites)').all().some(c=>c.name==='role_ids'))db.exec('ALTER TABLE invites ADD COLUMN role_ids TEXT');
// One-time migration preserves existing users; newly created users receive explicit roles.
db.exec(`
CREATE TABLE IF NOT EXISTS access_roles(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE,description TEXT NOT NULL,permissions TEXT NOT NULL,system INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS user_roles(user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,role_id TEXT NOT NULL REFERENCES access_roles(id) ON DELETE RESTRICT,PRIMARY KEY(user_id,role_id));
CREATE TABLE IF NOT EXISTS user_access(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,allow TEXT NOT NULL DEFAULT '[]',deny TEXT NOT NULL DEFAULT '[]',revision INTEGER NOT NULL DEFAULT 1,direct INTEGER NOT NULL DEFAULT 0);
`);
if(!db.prepare('PRAGMA table_info(user_access)').all().some(c=>c.name==='direct'))db.exec('ALTER TABLE user_access ADD COLUMN direct INTEGER NOT NULL DEFAULT 0');
db.transaction(()=>{
 const {presets}=require('../engine/access.cjs'),now=new Date().toISOString();
 for(const r of presets)db.prepare('INSERT OR IGNORE INTO access_roles(id,name,description,permissions,system,created_at,updated_at) VALUES(?,?,?,?,1,?,?)').run(r.id,r.name,r.description,JSON.stringify(r.permissions),now,now);
 if(!db.prepare("SELECT 1 FROM settings WHERE key='rbac_migration_v1'").get()){
  db.prepare("INSERT OR IGNORE INTO user_roles SELECT id,'analyst' FROM users WHERE role='user'").run();
  db.prepare("INSERT INTO settings(key,value) VALUES('rbac_migration_v1',?)").run(now);
 }
})();
db.exec(`CREATE TABLE IF NOT EXISTS ingestion_checks(id TEXT PRIMARY KEY,source_id TEXT NOT NULL,phase TEXT NOT NULL,status TEXT NOT NULL,code TEXT,last_attempt_at TEXT NOT NULL,last_success_at TEXT,observed_through TEXT,observations INTEGER,attempts INTEGER NOT NULL DEFAULT 0,failures INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS ingestion_events(id INTEGER PRIMARY KEY AUTOINCREMENT,source_id TEXT NOT NULL,phase TEXT NOT NULL,status TEXT NOT NULL,code TEXT,created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ingestion_events_source ON ingestion_events(source_id,id);`);
db.exec(`CREATE TABLE IF NOT EXISTS calendar_events(id TEXT PRIMARY KEY,source_id TEXT NOT NULL,payload TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,retrieved_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS calendar_events_source ON calendar_events(source_id);
CREATE TABLE IF NOT EXISTS calendar_overrides(event_id TEXT PRIMARY KEY REFERENCES calendar_events(id) ON DELETE CASCADE,payload TEXT NOT NULL DEFAULT '{}',hidden INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 1,updated_by TEXT NOT NULL,updated_at TEXT NOT NULL);`);
db.exec(`
CREATE TABLE IF NOT EXISTS sim_wallets(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),asset TEXT NOT NULL DEFAULT 'gold' CHECK(asset IN ('gold','usd')),currency TEXT NOT NULL CHECK((asset='gold' AND currency='USD') OR (asset='usd' AND currency='IRR')),cash_cents TEXT NOT NULL,deposits_cents TEXT NOT NULL,withdrawals_cents TEXT NOT NULL,realized_cents TEXT NOT NULL DEFAULT '0',fee_bps INTEGER NOT NULL,spread_bps INTEGER NOT NULL,revision INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL,UNIQUE(user_id,asset));
CREATE TABLE IF NOT EXISTS sim_quotes(id TEXT PRIMARY KEY,wallet_id TEXT NOT NULL REFERENCES sim_wallets(id),payload TEXT NOT NULL,created_at TEXT NOT NULL,expires_at TEXT NOT NULL,filled_event INTEGER);
CREATE TABLE IF NOT EXISTS sim_events(id INTEGER PRIMARY KEY AUTOINCREMENT,wallet_id TEXT NOT NULL REFERENCES sim_wallets(id),kind TEXT NOT NULL CHECK(kind IN ('buy','sell','deposit','withdraw')),client_id TEXT NOT NULL,request_hash TEXT NOT NULL,created_at TEXT NOT NULL,payload TEXT NOT NULL,UNIQUE(wallet_id,client_id));
CREATE TABLE IF NOT EXISTS sim_lots(id INTEGER PRIMARY KEY AUTOINCREMENT,wallet_id TEXT NOT NULL REFERENCES sim_wallets(id),product_id TEXT NOT NULL,buy_event INTEGER NOT NULL REFERENCES sim_events(id),remaining_atoms TEXT NOT NULL,remaining_cost_cents TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS sim_lots_wallet ON sim_lots(wallet_id,product_id,id);
CREATE INDEX IF NOT EXISTS sim_events_wallet ON sim_events(wallet_id,id);
CREATE TABLE IF NOT EXISTS sim_evaluations(event_id INTEGER PRIMARY KEY REFERENCES sim_events(id),settled_at TEXT NOT NULL,payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sim_marks(id INTEGER PRIMARY KEY AUTOINCREMENT,wallet_id TEXT NOT NULL REFERENCES sim_wallets(id),bucket TEXT NOT NULL,revision INTEGER NOT NULL,created_at TEXT NOT NULL,payload TEXT NOT NULL,UNIQUE(wallet_id,bucket,revision));
CREATE INDEX IF NOT EXISTS sim_marks_wallet ON sim_marks(wallet_id,id);
`);
// Preserve every legacy gold wallet ID, lot, event and mark while adding an independent IRR account.
if(!db.pragma('table_info(sim_wallets)').some(c=>c.name==='asset')){
 db.pragma('foreign_keys = OFF');
 try{db.transaction(()=>{
  db.exec(`CREATE TABLE sim_wallets_v2(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),asset TEXT NOT NULL DEFAULT 'gold' CHECK(asset IN ('gold','usd')),currency TEXT NOT NULL CHECK((asset='gold' AND currency='USD') OR (asset='usd' AND currency='IRR')),cash_cents TEXT NOT NULL,deposits_cents TEXT NOT NULL,withdrawals_cents TEXT NOT NULL,realized_cents TEXT NOT NULL DEFAULT '0',fee_bps INTEGER NOT NULL,spread_bps INTEGER NOT NULL,revision INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL,UNIQUE(user_id,asset));
INSERT INTO sim_wallets_v2(id,user_id,asset,currency,cash_cents,deposits_cents,withdrawals_cents,realized_cents,fee_bps,spread_bps,revision,created_at) SELECT id,user_id,'gold',currency,cash_cents,deposits_cents,withdrawals_cents,realized_cents,fee_bps,spread_bps,revision,created_at FROM sim_wallets;
DROP TABLE sim_wallets;
ALTER TABLE sim_wallets_v2 RENAME TO sim_wallets;`);
  if(db.pragma('foreign_key_check').length)throw Error('SIMULATOR_MIGRATION_FOREIGN_KEYS');
 }).immediate();}finally{db.pragma('foreign_keys = ON');}
}
db.exec(`CREATE TABLE IF NOT EXISTS forecast_selections(
 owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 market TEXT NOT NULL CHECK(market IN ('gold','usd')),cohort TEXT NOT NULL,selection TEXT NOT NULL,
 updated_at TEXT NOT NULL,attempted_at TEXT,failed INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(owner,market)); CREATE INDEX IF NOT EXISTS forecast_selection_cohort ON forecast_selections(market,cohort);`);
return db;}
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
function passwordHash(password){const salt=crypto.randomBytes(16).toString('hex'),value=crypto.scryptSync(password,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024}).toString('hex');return `scrypt$32768$${salt}$${value}`;}
function verifyPassword(password,encoded){try{const [method,cost,salt,expected]=encoded.split('$');if(method!=='scrypt'||cost!=='32768')return false;const b=crypto.scryptSync(password,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024}),a=Buffer.from(expected,'hex');return a.length===b.length&&crypto.timingSafeEqual(a,b);}catch{return false;}}
module.exports={openStore,hash,passwordHash,verifyPassword};
