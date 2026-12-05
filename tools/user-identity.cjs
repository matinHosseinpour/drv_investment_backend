// Local, deterministic transliteration. Suggestions never send names to an external service.
const names={محمد:'mohammad',محمدرضا:'mohammadreza',محمدعلی:'mohammadali',علی:'ali',علیرضا:'alireza',رضا:'reza',حسن:'hasan',حسین:'hossein',حسینی:'hosseini',حسینپور:'hosseinpour',احمد:'ahmad',احمدی:'ahmadi',محمود:'mahmoud',مهدی:'mahdi',مهدوی:'mahdavi',متین:'matin',مریم:'maryam',فاطمه:'fatemeh',زهرا:'zahra',زینب:'zeinab',سارا:'sara',سینا:'sina',امیر:'amir',امیرحسین:'amirhossein',امیرعلی:'amirali',امید:'omid',نوید:'navid',نرگس:'narges',نسرین:'nasrin',الهام:'elham',آرمان:'arman',آرش:'arash',کیان:'kian',کیانا:'kiana',نگار:'negar',نیما:'nima',مسعود:'masoud',سعید:'saeed',سعیدی:'saeedi',کریمی:'karimi',رضایی:'rezaei',مرادی:'moradi',اکبری:'akbari',محمدی:'mohammadi',دارویشی:'darvishi',درویشی:'darvishi'};
const letters={'ا':'a','آ':'a','أ':'a','إ':'a','ب':'b','پ':'p','ت':'t','ث':'s','ج':'j','چ':'ch','ح':'h','خ':'kh','د':'d','ذ':'z','ر':'r','ز':'z','ژ':'zh','س':'s','ش':'sh','ص':'s','ض':'z','ط':'t','ظ':'z','ع':'a','غ':'gh','ف':'f','ق':'gh','ک':'k','ك':'k','گ':'g','ل':'l','م':'m','ن':'n','و':'v','ؤ':'v','ه':'h','ة':'h','ی':'i','ي':'i','ئ':'i','ء':''};
function asciiDigits(value){return String(value).replace(/[۰-۹٠-٩]/g,d=>String(d.charCodeAt(0)-(d>='۰'&&d<='۹'?1776:1632)));}
function usernameStem(name){
 const clean=asciiDigits(name).toLowerCase().replace(/[يى]/g,'ی').replace(/ك/g,'ک').replace(/[\u064b-\u065f\u0670ـ]/g,'').trim();
 const stem=clean.split(/[\s\u200c\u200d_-]+/).map(word=>Object.hasOwn(names,word)?names[word]:[...word.normalize('NFKD')].map(c=>letters[c]??c).join('')).join('_').replace(/[^a-z0-9._-]/g,'').replace(/^[._-]+|[._-]+$/g,'').slice(0,32);
 return stem.length>=3?stem:'user'+(stem?'_'+stem:'');
}
function normalizeMobile(value){
 if(value==null||value==='')return null;
 if(typeof value!=='string'||value.length>60)throw Error('INVALID_MOBILE');
 let number=asciiDigits(value).trim().replace(/[\s()\-]/g,'');
 if(!number)return null;
 if(/^09\d{9}$/.test(number))number='+98'+number.slice(1);
 else if(/^9\d{9}$/.test(number))number='+98'+number;
 else if(/^989\d{9}$/.test(number))number='+'+number;
 else if(number.startsWith('00'))number='+'+number.slice(2);
 if(!/^\+[1-9]\d{7,14}$/.test(number)||number.startsWith('+98')&&!/^\+989\d{9}$/.test(number))throw Error('INVALID_MOBILE');
 return number;
}
function deviceInfo(ua,touchPoints=0){
 ua=String(ua||'').slice(0,1500);
 const browser=/Edg(?:e|A|iOS)?\//.test(ua)?'Edge':/(?:Firefox|FxiOS)\//.test(ua)?'Firefox':/SamsungBrowser\//.test(ua)?'Samsung Internet':/(?:Chrome|CriOS)\//.test(ua)?'Chrome':/Safari\//.test(ua)?'Safari':'مرورگر ناشناخته';
 const ipadDesktop=/Macintosh/.test(ua)&&Number.isSafeInteger(touchPoints)&&touchPoints>1;
 const os=ipadDesktop?'iPadOS':/Android/.test(ua)?'Android':/iPhone|iPad|iPod/.test(ua)?'iOS':/Windows/.test(ua)?'Windows':/Macintosh/.test(ua)?'macOS':/Linux/.test(ua)?'Linux':null;
 const version=ipadDesktop?null:(ua.match(/Android ([\d.]+)/)||ua.match(/(?:CPU (?:iPhone )?OS|iPhone OS) ([\d_]+)/)||ua.match(/Mac OS X ([\d_]+)/)||[])[1]?.replace(/_/g,'.')||null;
 const kind=ipadDesktop||/iPad|Tablet/.test(ua)||/Android/.test(ua)&&!/Mobile/.test(ua)?'tablet':/iPhone|iPod|Android.*Mobile/.test(ua)?'phone':os?'computer':'unknown';
 let model=ipadDesktop?'iPad':/iPhone/.test(ua)?'iPhone':/iPad/.test(ua)?'iPad':null;
 if(os==='Android'){const segment=ua.match(/Android [^;)]+;\s*([^)]*)/i)?.[1]?.split(';').map(x=>x.trim()).filter(x=>x&&!/^(?:[a-z]{2}(?:[-_][a-z]{2})?|[UWLK])$/i.test(x)).pop();model=segment?.split(/\s+Build\//)[0]?.slice(0,80)||null;if(model==='K')model=null;}
 return {browser,os,osVersion:version,kind,model};
}
module.exports={asciiDigits,usernameStem,normalizeMobile,deviceInfo};
