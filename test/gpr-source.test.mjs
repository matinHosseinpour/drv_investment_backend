import {test} from 'node:test';
import assert from 'node:assert/strict';
import {retrieveGpr,GPR_WEBSITE,GPR_AUTHOR_REPOSITORY} from '../collector/gpr-source.mjs';
test('GPR fallback retains the author identity and records only the successful retrieval source',async()=>{
 const source={id:'gpr',file:'gpr.xls',url:GPR_WEBSITE},result={url:GPR_WEBSITE},requests=[];
 await retrieveGpr(source,result,async s=>{requests.push(s.url);assert.equal(s.file,'gpr.xls');if(s.url===GPR_WEBSITE)throw Error('TLS connection timeout');});
 assert.deepEqual(requests,[GPR_WEBSITE,GPR_AUTHOR_REPOSITORY]);
 assert.equal(result.url,GPR_AUTHOR_REPOSITORY);assert.equal(result.primaryUrl,GPR_WEBSITE);
 const unavailable={url:GPR_WEBSITE};await assert.rejects(retrieveGpr(source,unavailable,async()=>{throw Error('unavailable');}));
 assert.deepEqual(unavailable,{url:GPR_WEBSITE});
 await assert.rejects(retrieveGpr({...source,url:'https://unapproved.example/data.xls'},{},async()=>{}),/UNEXPECTED_GPR_SOURCE/);
});
