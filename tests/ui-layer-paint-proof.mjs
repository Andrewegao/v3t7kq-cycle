import assert from 'node:assert/strict';
import test from 'node:test';
import {strictPaintReceipt} from '../tools/ui-layer-paint-proof.mjs';
const expected={layer:'cloud',beforeSequence:10,beforeIntentGeneration:2,model:'ecmwf',run:'2026-09-26T12:00:00Z',base:'/data/ecmwf/runs/2026092612/',cursorMs:1790438400000};
function fixture(layer='cloud') {
 const context={intentKey:layer,intentGeneration:3,model:expected.model,run:expected.run,base:expected.base,cursor:expected.cursorMs,swap:'idle',overlayGeneration:4};
 const events=[{sequence:11,stage:'deck-after',data:{...context,renderedGeneration:4}},
  {sequence:12,stage:'receipt-flush',data:{...context,renderedGeneration:4,accepted:true}},
  {sequence:13,stage:'layer-receipt',data:{...context,path:'deck',painted:layer}}];
 const layers=[{id:layer==='wind'?'wind-field':`${layer}-raster`,isLoaded:true,props:{visible:true,opacity:.85},state:{imageTexture:{},imageTexture2:{}}}];
 globalThis.document={body:{dataset:{}}};
 const state={layers:{[layer]:{visible:true}},manifest:{model:expected.model,init_time:expected.run,base:expected.base},cursorMs:expected.cursorMs};
 globalThis.window={__atmos:{store:{getState:()=>state},renderCausalDiagnostics:()=>({enabled:true,errors:0,events}),deckRenderedLayers:()=>layers}};
 return {events,layers,state,expected:{...expected,layer}};
}
test('requires a new exact accepted scalar Deck paint, not just selection and idle',()=>{
 const x=fixture();assert.equal(strictPaintReceipt(x.expected).owner,'deck');
 x.events.splice(0);assert.equal(strictPaintReceipt(x.expected),false);
});
test('rejects stale or skipped intent generations and changed forecast identities',()=>{
 for(const [key,value] of [['intentGeneration',2],['intentGeneration',4],['intentKey','gust'],['model','gfs'],['run','old'],['base','other'],['cursor',1]]){
  const x=fixture();x.events.forEach(event=>{event.data[key]=value;});assert.equal(strictPaintReceipt(x.expected),false,key);
 }
});
test('rejects stale receipt, wrong field, preview scalar, missing draw/flush and unbound Deck textures',()=>{
 for(const mutate of [x=>x.events[2].sequence=10,x=>x.events[2].data.painted='gust',x=>x.events[2].data.path='preview',
  x=>x.events.shift(),x=>x.events[1].data.accepted=false,x=>x.events[1].data.renderedGeneration=8,
  x=>x.layers[0].state.imageTexture2=null,x=>document.body.dataset.wlSwap='holding']){
  const x=fixture();mutate(x);assert.equal(strictPaintReceipt(x.expected),false);
 }
});
test('accepts exact native Temperature receipt without demanding Deck cache residency',()=>{
 const x=fixture('temp');x.layers.splice(0);x.events[2].data.path='preview';
 let argument;
 const proof=strictPaintReceipt(x.expected,arg=>{argument=arg;return {paintReceipt:x.events[2]};});
 assert.equal(proof.owner,'native');assert.equal(proof.authoritativeDeck,false);
 assert.deepEqual(argument,{afterSequence:10,manifest:{model:expected.model,init:expected.run,base:expected.base},cursorMs:expected.cursorMs});
 assert.equal(strictPaintReceipt(x.expected,()=>false),false);
 assert.equal(strictPaintReceipt(x.expected,()=>({paintReceipt:{sequence:12}})),false);
});
test('accepts exact painted native Wind with new causal receipt but without a Deck wind object',()=>{
 const x=fixture('wind');x.layers.splice(0);
 const proof=strictPaintReceipt(x.expected,()=>false,()=>({owner:'native'}));
 assert.equal(proof.owner,'native');assert.equal(proof.authoritativeDeck,false);
 assert.equal(strictPaintReceipt(x.expected,()=>false,()=>false),false);
 x.events[1].data.accepted=false;assert.equal(strictPaintReceipt(x.expected,()=>false,()=>({owner:'native'})),false);
});
test('Deck Temperature and Wind still require authoritative loaded textures',()=>{
 for(const layer of ['temp','wind']){
  const x=fixture(layer),temp=()=>({paintReceipt:x.events[2]}),wind=()=>({owner:'deck'});
  assert.equal(strictPaintReceipt(x.expected,temp,wind).authoritativeDeck,true);
  x.layers[0].state.imageTexture2=null;assert.equal(strictPaintReceipt(x.expected,temp,wind),false);
 }
});

// The order the app records when its native-to-Deck Temperature handoff settles inside a render callback.
function handoff() {
 const x=fixture('temp'),data=x.events[0].data,event=(sequence,stage,extra={})=>({sequence,stage,data:{...data,...extra}});
 x.events.splice(0,3,event(14,'deck-before',{swap:'holding'}),
  event(15,'temperature-authoritative',{swap:'holding',path:'handoff-settled',renderedGeneration:undefined}),
  event(16,'receipt-flush',{accepted:true}),event(17,'layer-receipt',{path:'deck',painted:'temp',renderedGeneration:undefined}),
  event(18,'deck-after'));
 x.event=event;
 // The pinned Atmos proof's result; each check below shows strictPaintReceipt does not just trust it.
 x.proof={paintReceipt:x.events[3],drawProof:{kind:'handoff-settled-in-render',begin:14,settled:15,end:18}};
 x.run=()=>strictPaintReceipt(x.expected,()=>x.proof);
 return x;
}
test('accepts Temperature whose handoff settles inside its own completed Deck render',()=>{
 const proof=handoff().run();
 assert.deepEqual(proof,{layer:'temp',owner:'deck',authoritativeDeck:true,intentGeneration:3,receiptSequence:17,overlayGeneration:4});
});
test('refuses the in-render handoff when any part of the bracket is missing, foreign or out of order',()=>{
 for(const at of [0,1,2,3,4]){const x=handoff();x.events.splice(at,1);assert.equal(x.run(),false,`missing event ${at}`);}
 for(const at of [0,1,2,3,4])for(const [key,value] of [['intentKey','gust'],['intentGeneration',2],['model','gfs'],['run','old'],
  ['base','other'],['cursor',1]]){
  const x=handoff();x.events[at].data[key]=value;assert.equal(x.run(),false,`event ${at} ${key}`);
 }
 for(const [at,key] of [[0,'renderedGeneration'],[1,'overlayGeneration'],[2,'renderedGeneration'],[3,'overlayGeneration'],[4,'renderedGeneration']]){
  const x=handoff();x.events[at].data[key]=5;assert.equal(x.run(),false,`event ${at} ${key}`);
 }
 // Only the opening draw and the settle may still be under the hold.
 for(const at of [2,3,4]){const x=handoff();x.events[at].data.swap='holding';assert.equal(x.run(),false,`event ${at} held`);}
 for(const mutate of [
  x=>{document.body.dataset.wlSwap='holding';},
  x=>{x.events[1].data.path='ordinary-paint';},                                    // no settle
  x=>{x.events[2].data.accepted=false;},
  x=>{x.events[3].data.painted='gust';},
  x=>{x.proof.paintReceipt={sequence:12};},
  x=>{x.events[0].sequence=10;x.proof.drawProof.begin=10;},                        // opened before this switch
  x=>{x.events[1].sequence=16;x.events[2].sequence=15;x.proof.drawProof.settled=16;}, // flushed before the settle
  x=>{x.events[0].sequence=15;x.events[1].sequence=14;Object.assign(x.proof.drawProof,{begin:15,settled:14});}, // settled before it opened
  x=>{x.events[3].sequence=18;x.events[4].sequence=17;x.proof.drawProof.end=17;},  // closed before the receipt
  x=>{x.events[0].stage='deck-after';},x=>{x.events[4].stage='deck-before';},
  x=>{x.events.splice(1,0,x.event(14.5,'deck-after',{swap:'holding'}));},          // another draw inside
  x=>{x.events.splice(4,0,x.event(17.5,'deck-before'));},
  x=>{x.layers[0].state.imageTexture2=null;},x=>{x.layers[0].isLoaded=false;},x=>{x.layers[0].props.opacity=0;},
 ]){const x=handoff();mutate(x);assert.equal(x.run(),false,mutate.toString());}
});
test('the in-render handoff needs the pinned Atmos proof to name it, and only for Temperature',()=>{
 for(const drawProof of [undefined,null,{},{kind:'completed-before-flush',draw:14},{kind:'handoff-settled-in-render'},
  {kind:'handoff-settled-in-render',begin:15,settled:14,end:18},{kind:'handoff-settled-in-render',begin:14,settled:15,end:99}]){
  const x=handoff();x.proof.drawProof=drawProof;assert.equal(x.run(),false,JSON.stringify(drawProof));
 }
 const x=handoff();for(const event of x.events)event.data.intentKey='cloud';
 x.events[3].data.painted='cloud';x.layers[0].id='cloud-raster';x.state.layers={cloud:{visible:true}};
 assert.equal(strictPaintReceipt({...x.expected,layer:'cloud'},()=>x.proof),false);
});

test('generated serialized predicate has no missing module closures',async()=>{
 const {addDiagnostics,PREFILL_ACTIVATE,PREFILL_WAIT}=await import('../tools/ui-layer-diagnostics.mjs');
 const generated=addDiagnostics('const page = await context.newPage();\n'+PREFILL_ACTIVATE+'\n'+PREFILL_WAIT,'','strict-paint');
 const declaration=generated.slice(generated.indexOf('const diagnosticPaintPredicate ='),generated.indexOf('\n  await diagnosticSnapshot'));
 const compile=new Function('temperatureSurfaceProof','windSurfaceProof',declaration+'\nreturn diagnosticPaintPredicate;');
 // Both helpers are serialized as source, just like the fixed controller's imported functions.
 const predicate=compile(function(){return false;},function(){return {owner:'native'};});
 const x=fixture('wind');x.layers.splice(0);
 assert.equal(predicate(x.expected).owner,'native');
 x.events[2].data.intentGeneration=2;assert.equal(predicate(x.expected),false);
});
