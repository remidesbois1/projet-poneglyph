#!/usr/bin/env node
// Offline only: never connects to storage or inference providers.
const fs=require('node:fs');
const {evaluate}=require('../../packages/shared/src/ocr-batch/evaluation');
const {NORMALIZATION_VERSION}=require('@poneglyph/shared/ocr-batch');
function syntheticFixture() {
  const voters=Array.from({length:5},(_,i)=>({recognizerId:`fake-${i}`,executionKey:`fake-${i}`,artifactRevision:'synthetic-v1',lineage:`family-${i%3}`}));
  return {synthetic:true,trainingOverlap:'synthetic; no real calibration',records:[
    ['normal',['A','A','A','A','B'],'A'],['minority',['A','A','A','A','B'],'B'],['wrong-unanimous',['A','A','A','A','A'],'B'],['timeout',['A','A','A','A',null],'A'],
  ].map(([id,texts,groundTruth])=>({id,chapterId:1,pageId:1,split:'test',groundTruth,config:{voters,policy:'supermajority'},
    region:{id,revision:1,imageFingerprint:'synthetic',flags:[]},predictions:texts.map((text,i)=>({id:`${id}-${i}`,...voters[i],regionId:id,
      regionRevision:1,imageFingerprint:'synthetic',normalizationVersion:NORMALIZATION_VERSION,attempt:1,text,outcome:text?'text':'timeout'}))}))};
}
if(require.main===module) {
  const args=process.argv.slice(2);const file=args[0];
  if(!file){process.stderr.write('Usage: node backend/scripts/evaluate_ocr_batch.js INPUT.json|--synthetic [--out REPORT.json]\n');process.exitCode=1;}
  else {const report=evaluate(file==='--synthetic'?syntheticFixture():JSON.parse(fs.readFileSync(file,'utf8')));
    const output=JSON.stringify(report,null,2)+'\n',out=args.indexOf('--out');
    if(out>=0)fs.writeFileSync(args[out+1],output);else process.stdout.write(output);}
}
module.exports={syntheticFixture};
