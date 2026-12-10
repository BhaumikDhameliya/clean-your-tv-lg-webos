// Standby can freeze the controller and its relay together while CLOCK_MONOTONIC
// keeps running. Waking must not look like a stalled controller. A real stop must
// also switch off boot start, because the boot service cannot see the stop flag.
const fs=require('fs'),path=require('path'),vm=require('vm'),a=require('node:assert/strict'),E=require('events');
const STATE='/media/developer/apps/usr/palm/applications/com.local.nativehome/state';
const EXIT=Symbol('exit');
function controller(opts={}){
 let now=1000,tick=null;const files=new Map(),logs=[],calls=[],workers=[],timeouts=[],exits=[];
 const status=opts.status||{returnValue:true,boot:'boot-b',state:{enabled:true,schema:3,boot:'boot-b'}};
 function Service(){this.register=()=>{};this.activityManager={create(){}};
  this.call=(uri,p,cb)=>{calls.push({uri,p});
   if(uri.endsWith('/status')){if(opts.statusSilent)return;return cb({payload:status});}
   if(uri.endsWith('/launch'))return cb({payload:{returnValue:opts.launchFails?false:true}});
   if(uri.endsWith('/disable')&&opts.slowService)return;
   cb({payload:{returnValue:true}});};}
 const missing=()=>Object.assign(Error('missing'),{code:'ENOENT'});
 for(const [k,v] of Object.entries(opts.files||{}))files.set(k,v);
 const fakefs={existsSync:p=>files.has(p),writeFileSync:(p,s)=>files.set(p,String(s)),chmodSync(){},
  renameSync:(x,y)=>{files.set(y,files.get(x));files.delete(x);},unlinkSync:p=>{if(!files.delete(p))throw missing();},
  appendFileSync:(p,s)=>{if(p.endsWith('controller.log'))logs.push(JSON.parse(s));},
  readFileSync(p){if(p.endsWith('/apps.json'))return '["com.example.video"]';if(files.has(p))return files.get(p);throw missing();}};
 function spawn(file,args){const c=new E();c.args=args||[];c.pid=100+workers.length;c.stdout=new E();c.stderr=new E();
  c.stdin=new E();c.stdin.writes=[];c.stdin.write=x=>c.stdin.writes.push(x);c.stdin.end=()=>{};c.killed=[];c.kill=s=>c.killed.push(s);
  workers.push(c);return c;}
 const permissions=()=>true;permissions.readKey=()=>({ok:true,key:'test-key'});
 const context={Buffer,console,require(n){
   if(n==='./state-permissions')return permissions;if(n==='fs')return fakefs;if(n==='child_process')return{spawn};
   if(n==='/usr/lib/node_modules/webos-service')return Service;if(n==='./screen-watch')return()=>({close(){}});
   return require('../native/app/'+n.slice(2));},
  process:{argv:['node','app',JSON.stringify(opts.params||{nativeHomeAuto:true})],pid:1,getuid:()=>5941,
   hrtime:()=>[Math.floor(now/1000),(now%1000)*1e6],on(){},exit(c){exits.push(c);throw EXIT;}},
  setTimeout(fn,ms){timeouts.push({fn,ms});return timeouts.length;},clearTimeout(){},
  setInterval(fn){tick=fn;return 1;},clearInterval(){tick=null;}};
 function run(fn){try{fn();}catch(e){if(e!==EXIT)throw e;}}
 run(()=>vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../native/app/native.js'),'utf8'),context));
 const relays=()=>workers.filter(w=>w.args[0]!=='cleanup');
 const api={logs,calls,files,exits,workers,relays,run,
  boot(){run(()=>timeouts.find(t=>t.ms===0||t.ms===1000).fn());},
  ready(){run(()=>relays().at(-1).stdout.emit('data',Buffer.from('READY\n')));},
  ack(){run(()=>relays().at(-1).stdout.emit('data',Buffer.from('P\n')));},
  advance(ms){now+=ms;},
  tick(){if(tick)run(tick);},
  normal(n=5){for(let i=0;i<n;i++){api.advance(400);api.tick();api.ack();}},
  relayExit(code){if(code!==25)files.set(STATE+'/blocked','stopped');run(()=>relays().at(-1).emit('exit',code,null));},
  finishCleanup(){const c=workers.filter(w=>w.args[0]==='cleanup').at(-1);if(c)run(()=>c.emit('exit',0));},
  blocked(){return files.has(STATE+'/blocked');},
  disabled(){return calls.some(c=>c.uri==='luna://com.local.nativehome.service/disable');},
  events(name){return logs.filter(l=>l.event===name);},
  fireTimeout(ms){const t=timeouts.find(x=>x.ms===ms&&!x.fired);a.ok(t,'no '+ms+' ms timer');t.fired=true;run(t.fn);}};
 return api;
}
const MINUTE=60000;

{ // Waking from standby: the relay noticed the gap first.
 const c=controller();c.boot();c.ready();c.normal();
 c.advance(28*MINUTE);c.relayExit(20);
 a.equal(c.blocked(),false,'standby wake must not set the stop flag');
 a.equal(c.exits.length,0,'controller keeps running');a.equal(c.disabled(),false);
 a.equal(c.relays().length,2,'a new relay replaces the one that timed out');
 a.equal(c.events('worker-restart').length,1);a.equal(c.events('worker-restart')[0].reason,'frozen');
 c.ready();c.normal();a.equal(c.relays()[1].killed.length,0);a.equal(c.blocked(),false);
}
console.log('PASS: relay timeout after a standby freeze restarts the relay instead of stopping Helper');

{ // Waking from standby: the controller timer ran first.
 const c=controller();c.boot();c.ready();c.normal();
 c.advance(28*MINUTE);c.tick();
 a.equal(c.relays()[0].killed.length,0,'controller watchdog must not kill a relay that was frozen too');
 a.equal(c.events('controller-frozen').length,1);
 c.relayExit(20);a.equal(c.blocked(),false);a.equal(c.relays().length,2);
 c.ready();c.normal();a.equal(c.blocked(),false);a.equal(c.exits.length,0);
}
console.log('PASS: controller-first wake resets its watchdog and still tolerates the relay timeout');

{ // A relay that wakes, gets pinged again, and keeps running needs no restart.
 const c=controller();c.boot();c.ready();c.normal();
 c.advance(5*MINUTE);c.tick();c.ack();c.normal();
 a.equal(c.relays().length,1);a.equal(c.relays()[0].killed.length,0);a.equal(c.blocked(),false);
}
console.log('PASS: surviving relay continues after a freeze');

{ // Genuine relay timeout while the controller kept running still stops Helper.
 const c=controller();c.boot();c.ready();c.normal();
 c.relayExit(20);c.finishCleanup();
 a.equal(c.blocked(),true);a.equal(c.disabled(),true,'stop flag also switches off boot start');
 a.deepEqual(c.exits,[20]);
 const disableAt=c.calls.findIndex(x=>x.uri.endsWith('/disable'));a.ok(disableAt>=0);
}
console.log('PASS: genuine relay timeout keeps the stop policy and switches off boot start');

{ // Genuine stall of the relay: the controller watchdog still fires.
 const c=controller();c.boot();c.ready();c.normal();
 for(let i=0;i<8;i++){c.advance(400);c.tick();}
 a.equal(c.relays()[0].killed[0],'SIGKILL');a.equal(c.events('worker-watchdog').length>0,true);a.equal(c.events('controller-frozen').length,0);
}
console.log('PASS: relay stall with a running controller still triggers the controller watchdog');

{ // A relay that keeps dying right after a freeze restart is bounded.
 const c=controller();c.boot();c.ready();c.normal();
 for(let i=0;i<3;i++){c.advance(2000);c.relayExit(20);c.ready();c.normal();}
 a.equal(c.blocked(),false);a.equal(c.relays().length,4);
 c.advance(2000);c.relayExit(20);c.finishCleanup();
 a.equal(c.blocked(),true,'fourth quick freeze restart stops Helper');a.equal(c.disabled(),true);
}
console.log('PASS: quick repeated freeze restarts are limited to three in ten minutes');

{ // Normal use: many standby cycles, each followed by a minute or more of running.
 const c=controller();c.boot();c.ready();c.normal();
 for(let i=0;i<10;i++){c.advance(MINUTE);c.tick();c.ack();c.advance(3*MINUTE);c.relayExit(20);c.ready();c.normal();}
 a.equal(c.blocked(),false);a.equal(c.exits.length,0);a.equal(c.relays().length,11);
}
console.log('PASS: repeated standby cycles in normal use never stop Helper');

{ // Emergency stop (triple Home, code 22) also switches off boot start.
 const c=controller();c.boot();c.ready();c.normal();
 c.relayExit(22);c.finishCleanup();
 a.equal(c.blocked(),true);a.equal(c.disabled(),true);
}
console.log('PASS: emergency stop switches off boot start');

{ // A failed launcher launch at automatic start stops Helper and switches off boot start.
 const c=controller({launchFails:true});c.boot();
 a.equal(c.blocked(),true);a.equal(c.disabled(),true);a.deepEqual(c.exits,[3]);
}
console.log('PASS: failed automatic start switches off boot start');

{ // Manual start in a new boot re-arms boot start and claims this boot.
 const c=controller({params:{nativeHomeStart:true},status:{returnValue:true,boot:'boot-b',state:{enabled:true,schema:3,boot:'boot-a'}}});
 a.ok(c.calls.some(x=>x.uri==='luna://com.local.nativehome.service/enable'),'manual start claims the current boot');
 a.equal(c.calls.some(x=>x.uri==='luna://com.palm.activitymanager/create'),false,'no 10-second boot timer is created');
 const cancel=c.calls.find(x=>x.uri==='luna://com.palm.activitymanager/cancel');
 a.ok(cancel,'the old boot timer is removed by its creator');a.equal(cancel.p.activityName,'com.local.nativehome.boot');
 const d=controller({params:{nativeHomeStart:true},status:{returnValue:true,boot:'boot-b',state:{enabled:false}}});
 a.ok(d.calls.some(x=>x.uri==='luna://com.local.nativehome.service/enable'),'manual start re-arms a disabled boot start');
 const e=controller({status:{returnValue:true,boot:'boot-b',state:{enabled:true,schema:3,boot:'boot-b'}}});
 a.equal(e.calls.some(x=>x.uri.endsWith('/enable')),false,'automatic start of a claimed boot changes nothing');
}
console.log('PASS: manual start claims the current boot so the launcher does not start a second Helper');

{ // The Helper service may need a cold start, which takes seconds on the TV.
 const c=controller({slowService:true});c.boot();c.ready();c.normal();
 c.relayExit(0);c.finishCleanup();
 a.equal(c.blocked(),true);a.equal(c.disabled(),true);
 a.deepEqual(c.exits,[],'stop waits for the boot-start switch-off');
 c.fireTimeout(10000);a.deepEqual(c.exits,[0]);
 a.equal(c.events('boot-start-disable-timeout').length,1,'a missing reply is logged');
}
console.log('PASS: stop waits up to 10 seconds for a cold Helper service to switch off boot start');

// Boot start: webOS refuses the launcher's calls to the Helper service, so the
// launcher launches Helper with nativeHomeBoot and Helper decides for itself.
const LAUNCH='luna://com.webos.applicationManager/launch',ENABLE='luna://com.local.nativehome.service/enable';
const BOOT={params:{nativeHomeBoot:true}};
const launchedHome=c=>c.calls.some(x=>x.uri===LAUNCH&&x.p.id==='com.gathin.tvhome');
{ const c=controller({...BOOT,status:{returnValue:true,boot:'boot-b',state:{enabled:true,schema:3,boot:'boot-a'}}});c.boot();
 a.ok(c.calls.some(x=>x.uri===ENABLE),'claims this boot');a.equal(c.relays().length,1,'takes over the remote');
 a.equal(launchedHome(c),false,'never brings Home forward: the viewer may have opened an app');
 a.equal(c.events('boot-start-claimed').length,1);c.ready();c.normal();a.deepEqual(c.exits,[]);
}
console.log('PASS: boot start from the launcher claims the boot and starts without changing the screen');

for(const [name,status] of [['boot start off',{returnValue:true,boot:'boot-b',state:{enabled:false}}],
  ['already started this boot',{returnValue:true,boot:'boot-b',state:{enabled:true,schema:3,boot:'boot-b'}}],
  ['old state schema',{returnValue:true,boot:'boot-b',state:{enabled:true,boot:'boot-a'}}],
  ['service error',{returnValue:false}]]){
 const c=controller({...BOOT,status});c.boot();
 a.deepEqual(c.exits,[0],name+': exits');a.equal(c.relays().length,0,name+': never takes the remote');
 a.equal(c.calls.some(x=>x.uri===ENABLE),false,name+': does not claim');a.equal(launchedHome(c),false);
 a.equal(c.events('boot-start-skipped').length,1);
}
console.log('PASS: boot start is skipped when turned off, already used this boot, or unverifiable');

{ const c=controller({...BOOT,files:{[STATE+'/blocked']:'stopped'}});
 a.deepEqual(c.exits,[0]);a.equal(c.calls.length,0,'a stopped Helper does nothing at all');a.equal(c.relays().length,0);
}
console.log('PASS: a stopped Helper ignores boot start');

{ const c=controller({...BOOT,statusSilent:true});c.boot();
 a.equal(c.relays().length,0);a.deepEqual(c.exits,[]);
 // At power-on the first status reply took 14.5 s (2026-12-10); allow a wide margin.
 c.fireTimeout(60000);a.deepEqual(c.exits,[0]);a.equal(c.events('boot-start-skipped')[0].reason,'no-status');
}
console.log('PASS: boot start gives up after 60 seconds without a service reply');
