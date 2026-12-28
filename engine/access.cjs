// Registered resources are the authorization boundary. New resources start denied.
const resources=[
 {id:'gold',name:'اونس طلا',primary:true,forecast:true,factors:true},
 {id:'usd',name:'دلار',primary:true,forecast:true,factors:true}, {id:'silver',name:'نقره',primary:true}, {id:'copper',name:'مس',primary:true},
 {id:'gold18',name:'طلای ایران 18 عیار',primary:true,forecast:true,factors:true,fixedFormula:true},
 {id:'usd_istanbul',name:'دلار استانبول',primary:true},
 {id:'usd_aed',name:'دلار ضمنی درهم',primary:true},
 {id:'gold_fund_flow_iran',name:'ورود و خروج پول صندوق‌های طلای ایران',primary:true,flow:true},
 {id:'gold_fund_flow_global',name:'ورود و خروج پول صندوق‌های طلای خارجی',primary:true,flow:true},
 {id:'aed',name:'درهم امارات'},
 ...[['eur','یورو'],['usdt','تتر'],['mithqal','مثقال طلا'],['rebar','میلگرد'],['zinc','روی']].map(([id,name])=>({id,name})),
 ...require('./dashboard-assets.cjs').resources,
 {id:'iran_equities',name:'نمودار تکنیکال سهام ایران',symbolScoped:true},
 {id:'datasets',name:'آرشیو داده‌ها و عوامل پژوهش'},
];
const actions=[['chart.read','مشاهدهٔ قیمت و نمودار'],['drawings.write','ترسیم و ذخیرهٔ چیدمان شخصی'],['forecast.read','مشاهدهٔ پیش‌بینی آینده'],['factors.read','مشاهدهٔ عوامل و فرمول'],['factors.write','تغییر ترکیب عوامل'],['forecast.run','اجرای تحلیل و بازآموزی شخصی'],['backtest.run','اجرای بک‌تست'],['export','دریافت خروجی داده']];
const globalActions=[
 ['iran_stocks.read','مشاهدهٔ تحلیل و اسناد بورس ایران'],
 ['iran_stocks.trade','خریدوفروش آزمایشی سهام ایران و افزایش سرمایه'],
 ['iran_stocks.collect','درخواست دریافت گزارش نماد از کدال'],
 ['iran_stocks.relay','دریافت کدال با افزونه و رضایت کاربر این دستگاه'],
 ['gold_funds.read','مشاهدهٔ تحلیل صندوق‌های طلای ایران'],['gold_funds.trade','خریدوفروش آزمایشی صندوق‌های طلای ایران'],['gold_options.read','تحلیل اختیار صندوق‌های طلای ایران و ماشین‌حساب'],['changes.read','مشاهدهٔ تغییرات نرم‌افزار'],['calendar.read','مشاهدهٔ تقویم و نشانگر رویدادها'],['calendar.write','افزودن، ویرایش و حذف رویدادهای مشترک'],['monitor.read','مشاهدهٔ پایش داده‌ها'],['system.monitor','پایش زیرساخت سرور'],['users.read','مشاهدهٔ کاربران'],['users.write','ساخت و ویرایش کاربران'],['users.sessions','مشاهده و قطع نشست‌ها'],['users.passwords','بازنشانی رمز کاربران'],['roles.read','مشاهدهٔ نقش‌ها'],['roles.write','ساخت و ویرایش نقش‌ها'],['audit.read','مشاهدهٔ تاریخچهٔ مدیریت'],['invites.create','ساخت دعوت‌نامه'],['system.refresh','دریافت منابع سرور']];
// These permissions require explicit assignment, including for platform administrators.
const leverageActions=['gold','usd'].map(asset=>[
 asset+'.simulator.leverage','معاملات اهرمی آزمایشی '+(asset==='gold'?'اونس طلا':'دلار'),
]);
const explicitOnly=new Set(['iran_stocks.relay','iran_stocks.trade','gold_funds.trade','support.inbox','users.panels.read','users.panels.write',...leverageActions.map(([id])=>id)]);
globalActions.push(['users.panels.read','نمایش پنل کاربران؛ فقط خواندنی'],['users.panels.write','ویرایش پنل کاربران؛ خواندن و نوشتن']);
const chatActions=[['support.inbox','دریافت و پاسخ به گزارش‌های پشتیبانی'],['chat.read','مشاهدهٔ چت اعضا'],['chat.direct.send','ارسال پیام خصوصی'],['chat.group.send','ارسال پیام در گروه'],['chat.groups.create','ساخت گروه'],['chat.groups.manage','مدیریت گروه‌های خود']];
const simulatorActions=['gold','usd'].flatMap(asset=>[[asset+'.simulator.read','مشاهدهٔ شبیه‌ساز و سبد شخصی '+(asset==='gold'?'طلا':'دلار')],[asset+'.simulator.trade','خریدوفروش آزمایشی و مدیریت کیف پول '+(asset==='gold'?'دلاری طلا':'ریالی دلار')],[asset+'.simulator.automate','ثبت و مدیریت سفارش خودکار آزمایشی '+(asset==='gold'?'طلا':'دلار')]]);
const permissions=resources.flatMap(r=>actions.filter(([a])=>r.dashboardOnly?a==='chart.read':a==='chart.read'||a==='drawings.write'||a==='export'||r.forecast&&(!r.fixedFormula||['forecast.read','factors.read'].includes(a))).map(([action,name])=>({id:r.id+'.'+action,name,resource:r.id}))).concat([...simulatorActions,...leverageActions].map(([id,name])=>({id,name,resource:'simulator'}))).concat(chatActions.map(([id,name])=>({id,name,resource:'chat'}))).concat(globalActions.map(([id,name])=>({id,name,resource:'administration'})));
const known=new Set(permissions.map(p=>p.id));
function dependencies(id){if(['iran_stocks.relay','iran_stocks.trade','iran_stocks.collect','iran_equities.chart.read'].includes(id))return ['iran_stocks.read'];if(id==='gold_funds.trade')return ['gold_funds.read'];for(const asset of ['gold','usd']){if(id===asset+'.simulator.read')return [asset+'.chart.read'];if(id===asset+'.simulator.trade')return [asset+'.simulator.read'];if(id===asset+'.simulator.automate'||id===asset+'.simulator.leverage')return [asset+'.simulator.trade'];}const r=resources.find(r=>id.startsWith(r.id+'.'));if(r){const a=id.slice(r.id.length+1),chart=r.id+'.chart.read',forecast=r.id+'.forecast.read';return a==='chart.read'?[]:['export','drawings.write'].includes(a)?[chart]:a==='forecast.read'?[chart]:a==='factors.read'?[forecast]:a==='forecast.run'?[forecast]:a==='factors.write'?[r.id+'.factors.read',r.id+'.forecast.run']:a==='backtest.run'?[r.id+'.forecast.run']:[];}return ({'users.panels.read':['users.read'],'users.panels.write':['users.panels.read'],'calendar.write':['calendar.read'],'system.monitor':['monitor.read'],'users.write':['users.read','roles.read'],'users.sessions':['users.read'],'users.passwords':['users.read'],'roles.write':['roles.read'],'invites.create':['roles.read'],'chat.direct.send':['chat.read'],'chat.group.send':['chat.read'],'chat.groups.manage':['chat.group.send'],'chat.groups.create':['chat.groups.manage']})[id]||[];}
function normalize(values){if(!Array.isArray(values)||values.length>permissions.length||values.some(v=>typeof v!=='string'||!known.has(v)))throw Error('INVALID_PERMISSIONS');const result=new Set(values);for(const id of result)for(const d of dependencies(id))result.add(d);return [...result].sort();}
function effective(grants,deny=[]){const result=new Set(normalize(grants));for(const id of deny)result.delete(id);let changed;do{changed=false;for(const id of result)if(dependencies(id).some(d=>!result.has(d))){result.delete(id);changed=true;}}while(changed);return [...result].sort();}
function resolve(role,grants,deny=[]){const assigned=effective(grants,deny);return role==='admin'?[...new Set([...permissions.filter(p=>!explicitOnly.has(p.id)).map(p=>p.id),...assigned])].sort():assigned;}
function can(user,id){return known.has(id)&&((user?.role==='admin'&&!user.access?.direct&&!explicitOnly.has(id))||user?.access?.permissions?.includes(id)===true);}
function requirePermission(user,id){if(!can(user,id))throw Error('PERMISSION_DENIED');}
const chartPermissions=permissions.filter(p=>resources.some(r=>!r.dashboardOnly&&!r.symbolScoped&&r.id===p.resource)&&!p.id.endsWith('.drawings.write')).map(p=>p.id);
const presets=[
 ...['gold','usd'].map(asset=>({id:'paper-orders-'+asset,name:'سفارش‌گذار آزمایشی '+(asset==='gold'?'طلا':'دلار'),description:'سفارش شرطی و خودکار روی سبد شخصی؛ با مشاهدهٔ پیش‌بینی',permissions:normalize([asset+'.simulator.automate',asset+'.forecast.read']),system:true})),
 {id:'usd-simulator-trader',name:'معامله‌گر آزمایشی دلار',description:'خریدوفروش دلار با کیف پول ریالی و مشاهدهٔ پیش‌بینی؛ بدون دسترسی به سبد طلا',permissions:normalize(['usd.simulator.trade','usd.forecast.read']),system:true},
 {id:'simulator-trader',name:'معامله‌گر آزمایشی طلا',description:'کیف پول مجازی و خریدوفروش شخصی با مشاهدهٔ پیش‌بینی؛ بدون تغییر عوامل',permissions:normalize(['gold.simulator.trade','gold.forecast.read']),system:true},
 {id:'support-agent',name:'پشتیبانی',description:'صندوق مشترک گزارش‌ها و پاسخ به کاربران؛ بدون مدیریت سامانه یا چارت‌ها',permissions:['support.inbox'],system:true},
 {id:'chat-member',name:'عضو چت',description:'پیام خصوصی و گروهی؛ ساخت گروه نیاز به مجوز جدا دارد',permissions:normalize(['chat.direct.send','chat.group.send']),system:true},
 {id:'chat-organizer',name:'سازمان‌دهندهٔ چت',description:'پیام‌رسانی و ساخت و مدیریت گروه‌های خود',permissions:normalize(['chat.direct.send','chat.groups.create']),system:true},
 {id:'viewer',name:'مشاهده‌گر طلا',description:'فقط نمودار قیمت اونس طلا',permissions:['gold.chart.read'],system:true},
 {id:'forecast-viewer',name:'مشاهده‌گر پیش‌بینی طلا',description:'نمودار قیمت و پیش‌بینی آینده؛ بدون عوامل',permissions:normalize(['gold.forecast.read']),system:true},
 {id:'analyst',name:'تحلیل‌گر',description:'همهٔ امکانات فعلی چارت‌ها؛ بدون مدیریت کاربران',permissions:chartPermissions,system:true},
];
const aliases={lead_world:'lead_cdc',gold_world:'gold',silver_world:'silver',copper_world:'copper',zinc_world:'zinc',rebar_exchange:'rebar'};
const marketResource=id=>aliases[id]||resources.find(r=>r.id===id)?.id||null;
module.exports={resources,actions,globalActions,permissions,known,dependencies,normalize,effective,resolve,can,presets,marketResource,explicitOnly};
