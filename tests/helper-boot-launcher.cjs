// webOS refuses the launcher's calls to com.local.nativehome.service, but lets it
// launch apps. The launcher launches Helper once per page load, only while the
// launcher is on screen and the remote is quiet; Helper decides whether to start.
const fs=require('fs'),vm=require('vm'),a=require('node:assert/strict');
const source=fs.readFileSync('launcher/helper-boot.js','utf8');
const LAUNCH='luna://com.webos.applicationManager/launch';
function page(hidden,withBridge=true){
 const listeners={},calls=[],timers=new Map();let seq=0;
 const document={hidden,addEventListener:(e,f)=>(listeners[e]=listeners[e]||[]).push(f)};
 function PalmServiceBridge(){const b=this;b.call=(uri,p)=>calls.push({uri,p:JSON.parse(p),reply:r=>b.onservicecallback(JSON.stringify(r))});b.cancel=()=>{};}
 const context={document,window:{},JSON,setTimeout:(f,ms)=>{timers.set(++seq,{f,ms});return seq;},clearTimeout:id=>timers.delete(id)};
 if(withBridge)context.PalmServiceBridge=PalmServiceBridge;
 vm.runInNewContext(source,context);
 const fire=e=>(listeners[e]||[]).forEach(f=>f({}));
 return {calls,
  show(){document.hidden=false;fire('visibilitychange');},hide(){document.hidden=true;fire('visibilitychange');},
  key(){fire('keydown');},pointer(){fire('mousemove');},
  wait(ms){for(const [id,t] of [...timers]){if(t.ms<=ms){timers.delete(id);t.f();}else t.ms-=ms;}}};
}
let p=page(false);
a.equal(p.calls.length,0,'nothing happens at once');p.wait(2900);a.equal(p.calls.length,0);p.wait(200);
a.equal(p.calls.length,1,'one launch after three quiet seconds');
a.equal(p.calls[0].uri,LAUNCH);a.deepEqual(p.calls[0].p,{id:'com.local.nativehome',params:{nativeHomeBoot:true}});
p.calls[0].reply({returnValue:true});p.hide();p.show();p.wait(10000);a.equal(p.calls.length,1,'once per page load');
console.log('PASS: shown launcher launches Helper once, after three quiet seconds');

p=page(false);p.wait(2000);p.key();p.wait(2000);p.pointer();p.wait(2900);a.equal(p.calls.length,0,'activity postpones');
p.wait(200);a.equal(p.calls.length,1);
console.log('PASS: remote and pointer activity postpone the launch');

p=page(false);p.wait(1000);p.hide();p.wait(10000);a.equal(p.calls.length,0,'leaving the launcher cancels');
p.show();p.wait(3000);a.equal(p.calls.length,1,'returning re-arms');
console.log('PASS: leaving the launcher cancels; returning to it re-arms');

p=page(false);p.wait(3000);p.calls[0].reply({returnValue:false,errorText:'Unknown application'});
p.hide();p.show();p.wait(10000);a.equal(p.calls.length,1,'a TV without Helper gets one failed launch per page load');
console.log('PASS: no retry after a failed launch');

p=page(true);p.wait(10000);a.equal(p.calls.length,0,'a hidden launcher does nothing');p.show();p.wait(3000);a.equal(p.calls.length,1);
console.log('PASS: hidden launcher waits until it is shown');

page(false,false);
a.ok(!source.includes('com.local.nativehome.service'),'webOS denies the launcher calls to the Helper service');
a.ok(!/=>|\blet\b|\bconst\b|`/.test(source),'launcher code must stay ES5 for older webOS browsers');
a.ok(fs.readFileSync('launcher/index.html','utf8').includes('<script src="helper-boot.js"></script>'),'index.html loads helper-boot.js');
console.log('PASS: no bridge does nothing; no Helper service calls; ES5; page include');
