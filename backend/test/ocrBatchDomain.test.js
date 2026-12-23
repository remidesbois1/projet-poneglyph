const test = require('node:test');
const assert = require('node:assert/strict');
const d = require('@poneglyph/shared/ocr-batch');

function fixture(texts, options = {}) {
  const voters = texts.map((_, i) => ({ recognizerId: `m${i}`, executionKey: `e${i}`, artifactRevision: 'r1', lineage: `family${i % 3}` }));
  const region = { id: 'r', revision: 1, imageFingerprint: 'image', flags: [] };
  const predictions = texts.map((text, i) => ({ id: `p${i}`, regionId: 'r', regionRevision: 1,
    imageFingerprint: 'image', ...voters[i], attempt: 1, normalizationVersion: d.NORMALIZATION_VERSION,
    outcome: text === null ? 'timeout' : text === '' ? 'no_text' : 'text', text, truncated: null }));
  return { config: { voters, policy: 'supermajority', ...options }, region, predictions };
}
for (const [texts, accept] of [
  [['A','A','A','A','A'],true], [['A','A','A','A','B'],true], [['A','A','A','B','B'],false],
  [['A','A','A','B','C'],false], [['A','A','B','B','C'],false], [['A','A','A','A',null],false],
  [['A','A','A','A',''],false], [['A'],false], [['A','A'],true], [['A','B'],false],
  [['A','A','A'],true], [['A','A','B'],false], [['A','A','A','A'],true], [['A','A','A','B'],false],
  [['A','A','A','A','A','B'],true], [['A','A','A','A','B','B'],false],
]) test(`votes ${JSON.stringify(texts)} => ${accept}`, () => assert.equal(d.decide(fixture(texts)).autoAccept, accept));

test('strict and shadow policies never substitute a smaller denominator', () => {
  assert.equal(d.decide(fixture(['A','A','A','A','B'], { policy:'unanimous' })).autoAccept,false);
  assert.equal(d.decide(fixture(['A','A','A','A','A'], { policy:'review-only' })).autoAccept,false);
  const f=fixture(['A','A','A','A','A']); f.predictions.pop(); const result=d.decide(f);
  assert.equal(result.n,5); assert.equal(result.successful,4); assert.equal(result.autoAccept,false);
});
test('aliases, retries and arrival order cannot add votes or change a winner', () => {
  const f=fixture(['A','A','A','A','B']); const expected=d.decide(f);
  f.config.voters.push({...f.config.voters[0],executionKey:'z-alias'});
  f.predictions.push({...f.predictions[0],id:'alias',executionKey:'z-alias'});
  f.predictions.push({...f.predictions[0],id:'retry',attempt:0,text:'wrong'});
  assert.deepEqual(d.decide(f), expected);
  f.predictions.reverse(); assert.deepEqual(d.decide(f), expected);
});
test('unknown and related lineages cannot manufacture diversity', () => {
  const f=fixture(['A','A','A','A','B']); f.config.voters.forEach(m=>m.lineage='same');
  assert.ok(d.decide(f).reasons.includes('insufficient_lineage_diversity'));
  f.config.voters[0].lineage='unknown'; assert.equal(d.decide(f).autoAccept,false);
});
test('hard blockers override strong agreement and unknown confidence is not a blocker', () => {
  for (const patch of [{truncated:true},{invalidBlocks:1},{regionRevision:2},{association:'ambiguous'}]) {
    const f=fixture(['A','A','A','A','A']); Object.assign(f.predictions[0],patch); assert.equal(d.decide(f).autoAccept,false);
  }
  assert.equal(d.decide(fixture(['A','A','A','A','A'])).autoAccept,true);
});
test('NFC/whitespace only; deterministic representative retains literal text', () => {
  const f=fixture(['e\u0301\n  oui','é oui','é oui','é oui','É oui']);
  const r=d.decide(f); assert.equal(r.autoAccept,true); assert.equal(r.winner.text,'e\u0301\n  oui');
  for (const [a,b] of [['a','A'],['e','é'],["c'est",'c’est'],['!!','!'],['aa','a'],['mot.','mot']]) assert.notEqual(d.normalize(a),d.normalize(b));
});
const box=(x,y=0,w=20,h=20)=>({x,y,w,h});
const finding=(id,geometry,text='')=>({id,geometry,text});
const source=(id,findings,outcome='text')=>({id,findings,outcome});
test('reconciliation preserves both unmatched sets and all-empty crops', () => {
  const r=d.reconcile({width:200,height:200,sources:[source('yolo',[finding('a',box(0)),finding('b',box(60))]),source('page',[finding('x',box(0)),finding('z',box(100))])]});
  assert.equal(r.regions.length,3); assert.equal(r.regions[0].sources.length,2); assert.equal(r.regions[1].sources[0].text,'');
});
test('nested text/bubble geometry is matched without averaging', () => {
  const r=d.reconcile({width:200,height:200,sources:[source('yolo',[finding('a',box(0,0,100,100))]),source('page',[finding('x',box(35,35,30,30))])]});
  assert.equal(r.regions.length,1); assert.deepEqual(r.regions[0].geometry,box(0,0,100,100));
});
test('split/merge is explicit and never duplicates a page transcript', () => {
  const r=d.reconcile({width:200,height:200,sources:[source('yolo',[finding('a',box(0)),finding('b',box(25))]),source('page',[finding('x',box(0,0,45,20),'same')])]});
  assert.equal(r.regions.length,3); assert.ok(r.regions.every(x=>x.flags.includes('split_merge_conflict')));
  assert.equal(r.regions.flatMap(x=>x.sources).filter(x=>x.text==='same').length,1);
});
test('text does not influence spatial matching, invalid findings and outages remain visible', () => {
  const r=d.reconcile({width:200,height:200,sources:[source('yolo',[finding('a',box(0),'Oui'),finding('b',box(100),'Oui')]),
    source('page',[finding('c',box(100),'Oui'),finding('d',box(-20),'Oui')]),source('broken',[],'provider_error')]});
  assert.equal(r.regions[1].sources[1].id,'c'); assert.equal(r.invalid.length,1); assert.equal(r.diagnostics.length,1);
  assert.equal(r.successfulEmpty,false);
  assert.equal(d.reconcile({width:10,height:10,sources:[source('yolo',[],'no_text')]}).successfulEmpty,true);
});
test('existing annotations precede detector geometry and keep order conflicts', () => {
  const r=d.reconcile({width:200,height:200,existing:[{...finding('e',box(0)),existingBubbleId:4,order:1}],
    sources:[source('page',[{...finding('p',box(1)),order:2}])]});
  assert.equal(r.regions[0].existingBubbleId,4); assert.ok(r.regions[0].flags.includes('reading_order_conflict'));
});
test('aligned insertions/deletions do not mark all following words', () => {
  assert.deepEqual(d.alignedDiff('un chat noir','un petit chat noir').filter(x=>x.type==='insert').map(x=>x.text),['petit',' ']);
  assert.equal(d.alignedDiff('un petit chat noir','un chat noir').filter(x=>x.type==='equal').map(x=>x.text).join(''),'un chat noir');
});
test('audit sampling has a stable seed and at least one sample', () => {
  assert.equal(d.selectAudits(['a'],'seed').length,1); assert.deepEqual(d.selectAudits(['a','b','c'],'seed'),d.selectAudits(['c','b','a'],'seed'));
});
test('case preference groups case variants, retains actual uppercase evidence and is deterministic',()=>{
  const f=fixture(['bonjour Éva !','Bonjour Éva !','BONJOUR ÉVA !','bonjour éva !','bonjour éva !'],{ignoreCase:true});
  const original=structuredClone(f.predictions),vote=d.decide(f);
  assert.equal(vote.autoAccept,true);assert.equal(vote.winner.count,5);
  assert.equal(vote.winner.text,'BONJOUR ÉVA !');assert.equal(vote.winner.representativeId,'p2');
  f.predictions.reverse();assert.deepEqual(d.decide(f),vote);assert.deepEqual(f.predictions.reverse(),original);
  f.config.ignoreCase=false;assert.equal(d.decide(f).autoAccept,false);
  for(const [a,b] of [['e','é'],['Salut!','Salut?'],["c'est",'c’est'],['Aa','Aaa']])
    assert.equal(d.decide(fixture([a,b],{ignoreCase:true})).autoAccept,false);
});
test('zero sampling creates no hidden minimum audit; new configs prefer uppercase by default',()=>{
  assert.deepEqual(d.selectAudits(['a','b'],'seed',0),[]);
  const models=d.capabilities().filter(m=>['suryaWebgpu','falconWebgpu','readernet-yolo'].includes(m.executionKey));
  const input={voterKeys:['suryaWebgpu','falconWebgpu'],auditRate:0,availability:Object.fromEntries(models.map(m=>[m.executionKey,{available:true,artifactRevision:m.artifactRevision}]))};
  assert.equal(d.freezeConfig(input).ignoreCase,true);assert.equal(d.freezeConfig(input).auditRate,0);
  assert.equal(d.freezeConfig({...input,ignoreCase:false}).ignoreCase,false);
  assert.throws(()=>d.freezeConfig({...input,auditRate:-.01}),/invalid_audit_rate/);
});
module.exports={fixture};
