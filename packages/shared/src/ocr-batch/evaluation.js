'use strict';
const {decide,normalize,invariant,stableStringify}=require('./policy');
const {effectiveDecision,currentPredictions}=require('./state');
function editDistance(a,b) {
  let row=Array.from({length:b.length+1},(_,i)=>i);
  for(let i=0;i<a.length;i++) {const next=[i+1]; for(let j=0;j<b.length;j++)next.push(Math.min(next[j]+1,row[j+1]+1,row[j]+Number(a[i]!==b[j])));row=next;}
  return row[b.length];
}
function exportRecords(state,{includePseudoLabels=false,includeUnresolved=false}={}) {
  return state.regions.filter(r=>!r.retired).flatMap(r=>{
    const decision=effectiveDecision(state,r);
    const human=['confirmed','corrected'].includes(decision.kind);
    if(!human&&!(includePseudoLabels&&decision.kind==='auto')&&!includeUnresolved)return [];
    const page=state.pages.find(p=>p.id===r.pageId);
    return [{id:r.id,chapterId:state.job.chapterId,pageId:page.sourcePageId,region:r,
      config:state.job.config,predictions:currentPredictions(state,r),
      diagnosticPredictions:state.predictions.filter(p=>p.regionId===r.id),
      text:decision.text??null,provenance:human?`human_${decision.kind}`:decision.kind==='auto'?'consensus_only':'unresolved',
      independentlyLabeled:false,imageFingerprint:page.imageFingerprint}];
  });
}
function evaluate(input) {
  invariant(Array.isArray(input.records)&&input.records.length>0,'empty_evaluation');
  const chapterSplit=new Map(),pageSplit=new Map();
  for(const r of input.records) {
    invariant(['calibration','test'].includes(r.split),'missing_split');
    invariant(r.chapterId!=null&&r.pageId!=null&&typeof r.groundTruth==='string','missing_ground_truth');
    invariant(input.synthetic===true||r.independentlyLabeled===true,'non_independent_ground_truth');
    for(const [map,key] of [[chapterSplit,String(r.chapterId)],[pageSplit,`${r.chapterId}:${r.pageId}`]]) {
      invariant(!map.has(key)||map.get(key)===r.split,'split_leakage','Calibration et test doivent être disjoints par chapitre et page.');map.set(key,r.split);
    }
  }
  const reports={};
  for(const policy of ['unanimous','supermajority']) for(const split of ['calibration','test']) {
    const records=input.records.filter(r=>r.split===split);if(!records.length)continue;
    const rows=records.map(r=>{
      const result=decide({config:{...r.config,policy},region:r.region,predictions:r.predictions});
      const truth=normalize(r.groundTruth),text=normalize(result.winner?.text),wrong=text!==truth;
      const correctGroups=result.groups.filter(g=>g.key===truth);
      return {r,result,wrong,auto:result.autoAccept,cer:editDistance(Array.from(truth),Array.from(text)),chars:Array.from(truth).length,
        wer:editDistance(truth.split(/\s+/).filter(Boolean),text.split(/\s+/).filter(Boolean)),words:truth.split(/\s+/).filter(Boolean).length,
        minorityOnlyCorrect:wrong&&correctGroups.some(g=>g.count<result.winner.count),wrongUnanimous:wrong&&result.winner?.count===result.n,
        pattern:result.groups.map(g=>g.count).join('-')+`/${result.n}`};
    });
    const metrics=items=>{
      const n=items.length,auto=items.filter(x=>x.auto),wrong=items.filter(x=>x.wrong),sum=key=>items.reduce((s,x)=>s+x[key],0);
      return {regions:n,exactMatch:{numerator:n-wrong.length,denominator:n},cer:{edits:sum('cer'),characters:sum('chars'),rate:sum('chars')?sum('cer')/sum('chars'):null},
        wer:{edits:sum('wer'),words:sum('words'),rate:sum('words')?sum('wer')/sum('words'):null},
        autoAcceptanceCoverage:{numerator:auto.length,denominator:n},wrongAutoAccept:{numerator:auto.filter(x=>x.wrong).length,denominator:auto.length},
        disagreementRecall:{numerator:wrong.filter(x=>x.result.groups.length>1).length,denominator:wrong.length},
        unresolved:items.filter(x=>!x.auto).length,minorityOnlyCorrect:items.filter(x=>x.minorityOnlyCorrect).map(x=>x.r.id),
        wrongUnanimous:items.filter(x=>x.wrongUnanimous).map(x=>x.r.id)};
    };
    const breakdown={ensemble:{},pattern:{},coalition:{},characteristics:{}};
    for(const [dimension,keyFn] of Object.entries({ensemble:x=>x.r.config.voters.map(v=>`${v.recognizerId}@${v.artifactRevision}`).sort().join('+'),
      pattern:x=>x.pattern,coalition:x=>`${x.result.supporters.join('+')} [${x.result.winner?.lineages.join('+')||'unknown'}]`,
      characteristics:x=>stableStringify(x.r.characteristics||{unknown:true})})) {
      const groups=new Map();for(const row of rows){const key=keyFn(row);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(row);}
      for(const [key,value] of groups)breakdown[dimension][key]=metrics(value);
    }
    const chapters=[...new Set(records.map(r=>r.chapterId))];
    let uncertainty={method:'not estimated',reason:'Fewer than five independent chapters; no safety claim.'};
    if(chapters.length>=5) {
      let seed=1024;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
      const rates=[];
      for(let i=0;i<400;i++){
        const sample=chapters.flatMap(()=>{const key=chapters[Math.floor(random()*chapters.length)];return rows.filter(x=>x.r.chapterId===key&&x.auto);});
        if(sample.length)rates.push(sample.filter(x=>x.wrong).length/sample.length);
      }
      rates.sort((a,b)=>a-b);uncertainty={method:'chapter-cluster bootstrap, 400 draws, seed 1024',chapters:chapters.length,
        wrongAutoAccept95:rates.length?[rates[Math.floor(rates.length*.025)],rates[Math.min(rates.length-1,Math.floor(rates.length*.975))]]:null,
        caveat:'Descriptive interval; zero observed errors is not a certification.'};
    }
    reports[`${split}:${policy}`]={...metrics(rows),breakdown,uncertainty};
  }
  const coverage=input.coverage||[],order=input.readingOrder||[];
  return {synthetic:input.synthetic===true,calibration:input.synthetic?'UNMEASURED — SYNTHETIC FUNCTIONAL FIXTURE':'Independent labels reported by dataset author; verify provenance.',
    overlap:input.trainingOverlap||'unknown',normalization:'NFC and whitespace; case/punctuation preserved',reports,
    coverage:coverage.length?{pages:coverage.length,groundTruthRegions:coverage.reduce((s,p)=>s+p.groundTruthRegions,0),missed:coverage.reduce((s,p)=>s+p.missed,0),extra:coverage.reduce((s,p)=>s+p.extra,0)}:'unmeasured',
    readingOrder:order.length?{exactPages:order.filter(p=>p.exact).length,pages:order.length}:'unmeasured',
    humanReviewTime:input.records.some(r=>Number.isFinite(r.reviewSeconds))?{measuredRegions:input.records.filter(r=>Number.isFinite(r.reviewSeconds)).length,
      seconds:input.records.reduce((s,r)=>s+(Number.isFinite(r.reviewSeconds)?r.reviewSeconds:0),0)}:'unmeasured'};
}
module.exports={editDistance,evaluate,exportRecords};
