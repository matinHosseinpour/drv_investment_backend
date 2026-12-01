/* Explicit local operator command. Never print the generated password. */
require('dotenv').config({path:require('node:path').join(__dirname,'../.env'),quiet:true});
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {openStore,passwordHash}=require('./store.cjs');
(async()=>{
 const directory=path.resolve(process.env.STORAGE_DIR||path.join(__dirname,'../storage')),username=(process.env.ADMIN_USERNAME||'admin').trim().toLowerCase(),name=(process.env.ADMIN_NAME||'مدیر سامانه').trim(),email=process.env.ADMIN_EMAIL?.trim().toLowerCase()||null;
 if(!/^[a-z0-9._-]{3,40}$/.test(username)||name.length<2||name.length>80||(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))throw Error('Invalid administrator profile.');
 const file=path.join(directory,'gold.sqlite');
 if(fs.existsSync(file)){
  const Database=require('better-sqlite3'),existing=new Database(file),columns=existing.prepare('PRAGMA table_info(users)').all();
  try{if(columns.length&&!columns.some(c=>c.name==='username')){const backups=path.join(directory,'backups');fs.mkdirSync(backups,{recursive:true,mode:0o700});const backup=path.join(backups,'before-username-'+Date.now()+'.sqlite');await existing.backup(backup);fs.chmodSync(backup,0o600);}}finally{existing.close();}
 }
 const db=openStore(directory),credentialFile=path.join(directory,'admin-initial-credentials.txt');let createdFile=false;
 try{
  if(db.prepare('SELECT id FROM users WHERE username=?').get(username))throw Error('Username already exists; no account or password was changed.');
  const password=crypto.randomBytes(24).toString('base64url')+'-9a',id=crypto.randomUUID(),now=new Date().toISOString();
  fs.writeFileSync(credentialFile,'Username: '+username+'\nPassword: '+password+'\nCreated at: '+now+'\n\nPrivate local file. Change the password after signing in. Never commit or share this file.\n',{flag:'wx',mode:0o600});createdFile=true;
  db.transaction(()=>{db.prepare('INSERT INTO users(id,username,email,name,password,role,created_at) VALUES(?,?,?,?,?,?,?)').run(id,username,email,name,passwordHash(password),'admin',now);db.prepare('INSERT INTO audit(actor_id,target_id,action,created_at,details) VALUES(?,?,?,?,?)').run(id,id,'user_created',now,JSON.stringify({role:'admin',method:'local_operator'}));})();
  console.log('Administrator created. Private credentials file: '+credentialFile);
 }catch(error){if(createdFile)fs.unlinkSync(credentialFile);throw error;}finally{db.close();}
})().catch(error=>{console.error(error.message);process.exitCode=1;});
