/* Explicit operator command. Passwords never enter argv, logs or source control. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {openStore,passwordHash}=require('./store.cjs');
const localDirectory=path.resolve(__dirname,'../storage');
function validateLocalPassword({directory,environment,origin}){
 let url;try{url=new URL(origin);}catch{throw Error('Local password mode needs a loopback application origin.');}
 if(environment!=='development'||path.resolve(directory)!==localDirectory||!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||url.username||url.password)throw Error('Simple password mode is restricted to this checkout development store and a loopback origin.');
}
function provisionSupport({directory=localDirectory,username='support',localPassword,environment=process.env.NODE_ENV,origin=process.env.APP_ORIGIN||'http://localhost:3000'}={}){
 directory=path.resolve(directory);username=username.trim().toLowerCase();
 if(!/^[a-z0-9._-]{3,40}$/.test(username))throw Error('Invalid support username.');
 if(localPassword!==undefined){validateLocalPassword({directory,environment,origin});if(typeof localPassword!=='string'||localPassword.length<12||localPassword.length>128||/[\r\n\x00]/.test(localPassword))throw Error('Local support password must contain 12 to 128 characters.');}
 const db=openStore(directory),credentialFile=path.join(directory,'support-initial-credentials.txt');let createdFile=false;
 try{
  if(db.prepare('SELECT 1 FROM users WHERE username=?').get(username))throw Error('Support username already exists; no account or password was changed.');
  const role=db.prepare("SELECT permissions FROM access_roles WHERE id='support-agent' AND system=1").get();if(!role||JSON.stringify(JSON.parse(role.permissions))!==JSON.stringify(['support.inbox']))throw Error('Support role must grant the support mailbox only.');
  const password=localPassword??(crypto.randomBytes(24).toString('base64url')+'-9a'),id=crypto.randomUUID(),now=new Date().toISOString();
  fs.writeFileSync(credentialFile,'Username: '+username+'\nPassword: '+password+'\nCreated at: '+now+'\nScope: '+(localPassword===undefined?'Private support account':'LOCAL DEVELOPMENT ONLY - never copy to production')+'\n\nPrivate local file. Never commit or log this file.\n',{flag:'wx',mode:0o600});createdFile=true;
  db.transaction(()=>{
   db.prepare("INSERT INTO users(id,username,email,name,password,role,created_at) VALUES(?,?,NULL,?,?,'user',?)").run(id,username,'پشتیبانی',passwordHash(password),now);
   db.prepare("INSERT INTO user_roles(user_id,role_id) VALUES(?,'support-agent')").run(id);
   db.prepare('INSERT INTO audit(actor_id,target_id,action,created_at,details) VALUES(?,?,?,?,?)').run(null,id,'support_account_created',now,JSON.stringify({roleId:'support-agent',method:'local_operator',localDevelopment:localPassword!==undefined}));
  })();
  return {username,credentialFile,localDevelopment:localPassword!==undefined};
 }catch(error){if(createdFile)fs.unlinkSync(credentialFile);throw error;}finally{db.close();}
}
if(require.main===module){require('dotenv').config({path:path.resolve(__dirname,'../.env'),quiet:true});try{
 const args=process.argv.slice(2);if(args.some(a=>a!=='--local-password-stdin')||args.length>1)throw Error('Only --local-password-stdin is supported. Never pass a password as an argument.');
 const directory=path.resolve(process.env.STORAGE_DIR||localDirectory),local=args.includes('--local-password-stdin');
 if(local&&process.stdin.isTTY)throw Error('Local password mode needs private piped input; terminal password echo is not allowed.');
 if(local)validateLocalPassword({directory,environment:process.env.NODE_ENV,origin:process.env.APP_ORIGIN||'http://localhost:3000'});
 const result=provisionSupport({directory,username:process.env.SUPPORT_USERNAME||'support',...(local?{localPassword:fs.readFileSync(0,'utf8').replace(/\r?\n$/,'')}:{})});
 console.log('Support account created. Private credentials file: '+result.credentialFile);
 }catch(error){console.error(error.message);process.exitCode=1;}}
module.exports={provisionSupport,validateLocalPassword};
