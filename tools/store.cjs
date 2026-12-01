const Database=require('better-sqlite3');
const {mkdirSync}=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');
function openStore(directory){mkdirSync(directory,{recursive:true,mode:0o700});const db=new Database(path.join(directory,'gold.sqlite'));db.pragma('journal_mode = WAL');db.pragma('foreign_keys = ON');db.pragma('busy_timeout = 5000');db.exec(`
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,name TEXT NOT NULL,password TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('admin','user')),created_at TEXT NOT NULL,disabled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS invites(hash TEXT PRIMARY KEY,expires_at TEXT NOT NULL,used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS attempts(key TEXT PRIMARY KEY,count INTEGER NOT NULL,until_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS snapshots(id TEXT PRIMARY KEY,dataset_path TEXT NOT NULL,default_path TEXT,created_at TEXT NOT NULL,status TEXT NOT NULL,summary TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS refreshes(id TEXT PRIMARY KEY,started_at TEXT NOT NULL,finished_at TEXT,status TEXT NOT NULL,next_at TEXT NOT NULL,result TEXT);
CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),snapshot_id TEXT NOT NULL,type TEXT NOT NULL,status TEXT NOT NULL,progress TEXT,result_path TEXT,error TEXT,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS leases(key TEXT PRIMARY KEY,owner TEXT NOT NULL,expires INTEGER NOT NULL);
`);return db;}
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
function passwordHash(password){const salt=crypto.randomBytes(16).toString('hex'),value=crypto.scryptSync(password,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024}).toString('hex');return `scrypt$32768$${salt}$${value}`;}
function verifyPassword(password,encoded){try{const [method,cost,salt,expected]=encoded.split('$');if(method!=='scrypt'||cost!=='32768')return false;const b=crypto.scryptSync(password,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024}),a=Buffer.from(expected,'hex');return a.length===b.length&&crypto.timingSafeEqual(a,b);}catch{return false;}}
module.exports={openStore,hash,passwordHash,verifyPassword};
