const cheerio=require('cheerio');
const {validDate}=require('./gold-ridge-engine.js');
const months=['January','February','March','April','May','June','July','August','September','October','November','December'];
function reportDate(title){
 const body=title.match(/Shanghai Gold Price\s*[（(]([^）)]+)[）)]/i)?.[1]?.trim();if(!body)return null;
 let parts=body.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})$/);
 if(!parts){const m=body.match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/);if(m){const month=months.findIndex(x=>x.toLowerCase()===m[1].toLowerCase());if(month>=0)parts=[null,m[3],String(month+1),m[2]];}}
 if(!parts)return null;const date=parts.slice(1).map((x,i)=>i?x.padStart(2,'0'):x).join('-');return validDate(date)?date:null;
}
function index(html){const $=cheerio.load(html);return $('a[href*="/data_DailyReport/"]').toArray().flatMap(a=>{const title=$(a).find('.txt').text().trim()||$(a).text().trim(),date=reportDate(title),href=$(a).attr('href'),match=href?.match(/^\/data_DailyReport\/(\d+)$/);return date&&match?[{date,id:match[1],url:'https://en.sge.com.cn'+href,title}]:[];});}
function daily(html,expectedDate){
 const $=cheerio.load(html);$('script,style').remove();const title=$('h1,h2,h3').toArray().map(x=>$(x).text()).find(x=>reportDate(x)),date=reportDate(title||'');if(!date||date!==expectedDate)throw Error('SGE_REPORT_DATE_MISMATCH');
 const number=text=>{const s=text.replace(/,/g,'').trim();return /^\d+(?:\.\d+)?$/.test(s)?Number(s):null;};
 for(const table of $('table').toArray()){
  const rows=$(table).find('tr').toArray(),header=rows.findIndex(r=>/Close|收盘价/i.test($(r).text())&&/Variety|Contract|合约/i.test($(r).text()));if(header<0)continue;
  const names=$(rows[header]).children('td,th').toArray().map(x=>$(x).text().replace(/\s+/g,' ').trim().toLowerCase()).map(x=>({'合约':'contract','开盘价':'open','最高价':'high','最低价':'low','收盘价':'close','pict variety':'variety'}[x]||x)),ci=names.findIndex(x=>x==='close'),vi=names.findIndex(x=>/^(variety|contract)$/.test(x));if(ci<0||vi<0)continue;
  for(const row of rows.slice(header+1)){const cells=$(row).children('td,th').toArray().map(x=>$(x).text().replace(/\s+/g,' ').trim());if(cells[vi]?.replace(/[^a-z0-9]/gi,'').toUpperCase()!=='AU9999')continue;
   const close=number(cells[ci]||'');if(!(close>0&&close<10000))return {date,close:null,reason:'no_published_close'};
   const values=Object.fromEntries(['open','high','low'].map(k=>[k,number(cells[names.indexOf(k)]||'')])),ohlcValid=Object.values(values).every(v=>v>0)&&values.low<=Math.min(values.open,close)&&values.high>=Math.max(values.open,close);
   return {date,close,...(ohlcValid?values:{}),ohlcValid,unit:'CNY / gram',contract:'Au99.99'};
  }
  return {date,close:null,reason:'contract_not_reported'};
 }
 if(!$('table').length)return {date,close:null,reason:'official_report_has_no_price_table'};throw Error('SGE_REPORT_TABLE_UNRECOGNIZED');
}
module.exports={reportDate,index,daily};
