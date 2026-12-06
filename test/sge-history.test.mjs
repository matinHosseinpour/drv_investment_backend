import {test} from 'node:test';import assert from 'node:assert/strict';import parser from '../engine/sge-history.cjs';
test('historical SGE list dates come from the trading report title, not its later publication date',()=>{
 const html='<a href="/data_DailyReport/515099"><span class="txt">Shanghai Gold Price (2003.3.28)</span><span class="pull-right">03-04-01</span></a>';
 assert.equal(parser.index(html)[0].date,'2003-03-28');assert.equal(parser.reportDate('Shanghai Gold Price (January 4, 2006)'),'2006-01-04');assert.equal(parser.reportDate('Shanghai Gold Price (2003.2.30)'),null);
});
test('official report uses the Au99.99 close column, distinct from weighted price and other contracts',()=>{
 const html='<h3>Shanghai Gold Price (January 4, 2006)</h3><table><tr><th>Variety</th><th>Open</th><th>High</th><th>Low</th><th>Close</th><th>Weighted Average Price</th></tr><tr><td>Au9995</td><td>138.00</td><td>138.31</td><td>138.00</td><td>138.15</td><td>138.17</td></tr><tr><td>Au9999</td><td>138.20</td><td>138.65</td><td>138.20</td><td>138.21</td><td>138.47</td></tr></table>';
 assert.deepEqual(parser.daily(html,'2006-01-04'),{date:'2006-01-04',close:138.21,open:138.2,high:138.65,low:138.2,ohlcValid:true,unit:'CNY / gram',contract:'Au99.99'});assert.throws(()=>parser.daily(html,'2006-01-05'),/DATE_MISMATCH/);
 assert.equal(parser.daily(html.replace('<td>138.21</td>','<td>--</td>'),'2006-01-04').close,null);
});
