// Artificial PNGs are unit-test fixtures only; release captures always use the browser.
import {deflateSync} from 'node:zlib';
import {createRequire} from 'node:module';
const e=createRequire(import.meta.url)('../engine/releases.cjs');
function crc(data){let c=0xffffffff;for(const byte of data){c^=byte;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;}
function chunk(type,data){const b=Buffer.alloc(data.length+12);b.writeUInt32BE(data.length);b.write(type,4);data.copy(b,8);b.writeUInt32BE(crc(b.subarray(4,-4)),b.length-4);return b;}
export function png(width=390,height=844){const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.alloc((width*3+1)*height))),chunk('IEND',Buffer.alloc(0))]);}
export function bundle(){const p=png();return {manifest:{schema:1,id:'release-unit-1',version:'unit-1',title:'نسخهٔ آزمایشی',commits:{front:'a'.repeat(40),backend:'b'.repeat(40)},capturedAt:new Date().toISOString(),requiredTargets:['changes','users'],changes:[{target:'changes',summary:'تاریخچهٔ تغییرات',images:['changes-mobile']},{target:'users',summary:'مجوزهای کاربران',images:['users-mobile']}]},images:['changes','users'].map(target=>({id:target+'-mobile',target,sha256:e.sha(p),width:390,height:844,data:p.toString('base64')}))};}
