const {parentPort,workerData}=require('node:worker_threads'),fs=require('node:fs');
try{const {Engine}=require('../engine/usd-models.cjs'),data=JSON.parse(fs.readFileSync(workerData.dataset,'utf8')),engine=new Engine(data,workerData.options.featureIds);let report;
if(workerData.type==='default'||workerData.type==='forecast')report={report:engine.forecast(workerData.options),horizons:engine.horizons(workerData.options.today)};
else if(workerData.type==='backtest')report={report:engine.backtest(workerData.options.originDate)};
else if(workerData.type==='revision')report={report:engine.revision(workerData.options.targetDate,workerData.options.today)};
else throw Error('INVALID_USD_JOB');
fs.writeFileSync(workerData.output+'.tmp',JSON.stringify(report));fs.renameSync(workerData.output+'.tmp',workerData.output);parentPort.postMessage({type:'done'});
}catch(e){parentPort.postMessage({type:'error',error:e.message});}
