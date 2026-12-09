// Ephemeral least-privilege production probe; all credentials and cookies stay in memory.
const {randomUUID,randomBytes}=require('node:crypto'),path=require('node:path');
const {openStore,passwordHash}=require('./store.cjs');
async function verify(url=process.env.APP_ORIGIN,{fetcher=fetch,directory=process.env.STORAGE_DIR||path.resolve(__dirname,'../storage')}={}){
 const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||u.port||!['','/'].includes(u.pathname))throw Error('HTTPS_REQUIRED');
 const db=openStore(directory),id=randomUUID(),username='ci_'+randomBytes(12).toString('hex'),password=randomBytes(32).toString('base64url');let cookie;
 async function request(route,method='GET',body){const r=await fetcher(u.origin+'/api'+route,{method,headers:{Origin:u.origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(20000)});return r;}
 try{
  db.transaction(()=>{db.prepare('INSERT INTO users(id,username,email,name,password,role,created_at) VALUES(?,?,NULL,?,?,?,?)').run(id,username,'آزمون موقت انتشار',passwordHash(password),'user',new Date().toISOString());db.prepare('INSERT INTO user_access(user_id,allow,direct) VALUES(?,?,1)').run(id,JSON.stringify(['gold.chart.read']));})();
  const login=await request('/auth/login','POST',{username,password});if(!login.ok)throw Error('LOGIN_FAILED');cookie=login.headers.get('set-cookie')?.split(';')[0];if(!cookie||!cookie.startsWith('__Host-gold_session='))throw Error('SECURE_SESSION_REQUIRED');
  const session=await request('/auth/me');if(!session.ok)throw Error('SESSION_FAILED');
  const {user}=await session.json();if(user?.id!==id)throw Error('SESSION_FAILED');
  if(user.access?.direct!==true||user.access?.permissions?.join(',')!=='gold.chart.read')throw Error('DIRECT_ACCESS_FAILED');
  for(const route of ['/admin/users','/changes'])if((await request(route)).status!==403)throw Error('RBAC_FAILED');
  if((await request('/simulator?asset=usd')).status!==403)throw Error('USD_SIMULATOR_RBAC_FAILED');
  db.prepare('UPDATE user_access SET allow=?,revision=revision+1 WHERE user_id=?').run(JSON.stringify(['gold.chart.read','usd.chart.read','usd.simulator.read']),id);
  const paper=await request('/simulator?asset=usd');if(!paper.ok||(await paper.json()).currency!=='IRR')throw Error('USD_SIMULATOR_READ_FAILED');
  for(const [route,method] of [['wallet','POST'],['quotes','POST'],['orders','POST'],['funds','POST'],['settings','PATCH']])if((await request('/simulator/'+route+'?asset=usd',method,{})).status!==403)throw Error('USD_SIMULATOR_WRITE_RBAC_FAILED');
  if((await request('/simulator?asset=gold')).status!==403)throw Error('GOLD_SIMULATOR_RBAC_FAILED');
  db.prepare('UPDATE user_access SET allow=?,revision=revision+1 WHERE user_id=?').run(JSON.stringify(['gold.chart.read']),id);if((await request('/simulator?asset=usd')).status!==403)throw Error('USD_SIMULATOR_REVOCATION_FAILED');
  if(!(await request('/auth/logout','POST',{})).ok||(await request('/auth/me')).status!==401)throw Error('REVOCATION_FAILED');
  return {status:'passed',scope:'https_login_scoped_rbac_usd_simulator_logout',ephemeralAccountRemoved:true};
 }finally{db.transaction(()=>{db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);db.prepare('DELETE FROM user_roles WHERE user_id=?').run(id);db.prepare('DELETE FROM user_access WHERE user_id=?').run(id);db.prepare('DELETE FROM users WHERE id=?').run(id);})();db.close();}
}
if(require.main===module)verify().then(r=>console.log(JSON.stringify(r))).catch(()=>{console.error('Authenticated release verification failed; credentials were not logged.');process.exitCode=1;});
module.exports={verify};
