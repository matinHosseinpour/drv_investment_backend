import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {treasuryContext}=createRequire(import.meta.url)('../engine/treasury-context.cjs');

test('yield context preserves percentages, zero/negative yields and publication gaps without future fill',()=>{
 const data={asOfDate:'2024-01-08',series:{DGS2:[['2024-01-04',4.69],['2024-01-05',0],['2024-01-08',-0.1],['2024-01-09',99]],DGS10:[['2024-01-04',4.94],['2024-01-05',null],['2024-01-08',4.9]]}};
 const report=treasuryContext(data,{start:'2024-01-04',end:'2024-02-01'},'snapshot-original');
 assert.equal(report.snapshotId,'snapshot-original');assert.equal(report.unit,'percent_per_annum');
 assert.deepEqual(report.series[0].points,[['2024-01-04',4.69],['2024-01-05',0],['2024-01-06',null],['2024-01-07',null],['2024-01-08',-0.1]]);
 assert.equal(report.series[0].observations,3);assert.equal(report.series[0].observedThrough,'2024-01-08');
 assert.equal(new Map(report.series[1].points).get('2024-01-05'),null);
 assert.ok(report.series.every(s=>s.points.every(([date])=>date<=data.asOfDate)));
 assert.ok(report.series.every(s=>s.sourceUrl.endsWith(s.id)));
});

test('a range with no published observations reports unavailable rates without carrying an earlier value',()=>{
 const report=treasuryContext({asOfDate:'2024-01-08',series:{DGS2:[['2024-01-04',4.69]]}},{start:'2024-01-05',end:'2024-01-09'},'old');
 assert.equal(report.series[0].observations,0);assert.deepEqual(report.series[0].points,[]);assert.equal(report.series[0].lastInRange,null);assert.equal(report.series[0].observedThrough,'2024-01-04');
 assert.equal(report.series[1].observedThrough,null);assert.deepEqual(report.series[1].points,[]);
});
