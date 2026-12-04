const {targets}=require('./releases.cjs');
const all=targets.map(t=>t.id);
const rules=[
 [/^releases\/mobile\//,['changes']],
 [/IndicatorSettings|ChartScope|ChartWorkbench|WorkbenchDialog|DrawingProperties|useChartDrawings|useChartLayout|ChartCompare|PriceStyle|price-styles|drawing-tools|drawing-contracts|drawing-kinds|chart-workspaces|chart-workbench/,['chart','horizons','backtest','gold-history','usd','usd-horizons','usd-backtest','usd-history','factors','markets','commodities','simulator']],
 [/TodayLine|chart-clock/,['chart','horizons','gold-history','usd-history']],
 [/PredictionHistory/,['gold-history','usd-history']],
 [/forecast-history/,['gold-history']],
 [/src\/app\/charts\//,['chart','usd','asset-tabs','navigation']],
 [/UsdWorkspace|usd-models|usd-data|usd-specification|usd-calculate|usd-irr/,['usd','usd-horizons','usd-backtest','usd-revision','usd-factors','usd-sources']],
 [/ResourceLinks/,['chart','usd','navigation']],
 [/src\/technical\.ts/,['monitoring','chart','usd']],
 [/FactorHistory|HorizonForecasts|PredictionHistory|FactorControls|FactorOverlays/,['factors','horizons','usd']],
 [/ViewportBoundary|viewport-bounds|mobile-viewport\.css/,all],
 [/Changes|changes\/|WorkspaceMore|release|releases|\/changes\./,['changes','navigation']],
 [/ReleaseFocus/,['chart','horizons','factors','backtest','navigation']],
 [/Dashboard|AccessWorkspace/,all.filter(id=>!['calendar','monitoring'].includes(id))],
 [/UsersPanel|AccessSettings|engine\/access\.cjs|src\/users|src\/access/,['users']],
 [/Simulator|simulator|paper-/,['simulator']],
 [/Calendar|calendar|EconomicCalendar/,['calendar','chart']],
 [/Monitoring|technical|indicator/,['monitoring','chart']],
 [/Messenger|Chat|chat|Bug|Screenshot|Floating|capture/,['chat']],
 [/Market|market|commodit/,['markets','commodities']],
 [/Horizon|horizon/,['horizons']],
 [/Backtest|backtest/,['backtest']],
 [/Factor|factor|Treasury/,['factors']],
 [/auth|Auth|Session|login|Login|AccessDenied/,['account','users']],
 [/Chart|chart-|forecast|models|model|engine\/|workers\//,['chart','horizons']],
 [/(?:globals|components)\.css|layout\.|Theme|Skeleton|Pwa|splash|public\//,all],
 [/src\/app\/page\./,['chart','navigation']],
 [/src\/(main|db|config)\.|tools\/store\.cjs/,['changes']],
];
const nonVisual=/^(AGENTS\.md|README\.md|DESIGN\.md|docs\/|deploy\/|releases\/|tools\/|test\/|\.github\/|seed\/|collector\/|Dockerfile|compose\.yml|package(-lock)?\.json|requirements\.txt|tsconfig|next\.config|\.gitignore|\.dockerignore)/;
function coverage(files,overrides={}){
 const result=new Set(),mapped=[];
 for(const {repo,path} of files){
  if(typeof path!=='string'||path.startsWith('/')||path.includes('\\')||path.split('/').some(part=>part==='..'||part==='.')||!['front','backend'].includes(repo))throw Error('INVALID_PATH');
  const override=overrides[repo+'/'+path],match=rules.find(([re])=>re.test(path)),ids=override||match?.[1]||(nonVisual.test(path)?['changes']:null);
  if(!ids||!Array.isArray(ids)||!ids.length||ids.some(id=>!all.includes(id)))throw Error('UNMAPPED_CHANGE: '+repo+'/'+path);
  ids.forEach(id=>result.add(id));mapped.push({repo,path,targets:ids});
 }
 return {targets:[...result].sort(),files:mapped};
}
module.exports={coverage};
