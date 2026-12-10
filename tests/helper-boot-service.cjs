// A native launch can take the screen from the app the viewer opened, so the
// periodic boot activity must never launch Helper. The launcher starts it instead
// (see helper-boot.js); webOS denies the launcher calls to this service.
const fs=require('fs'),vm=require('vm'),a=require('node:assert/strict');
const LAUNCH='luna://com.webos.applicationManager/launch',STATE='/service/state/startup-state.json';
function service(initial,options={}){
 const files=new Map(),methods={},calls=[];
 if(initial)files.set(STATE,JSON.stringify(initial));
 files.set('/proc/sys/kernel/random/boot_id','uuid-1\n');files.set('/proc/stat','cpu 1\nbtime 500\n');
 if(options.blocked)files.set('/media/developer/apps/usr/palm/applications/com.local.nativehome/state/blocked','stopped');
 const missing=()=>Object.assign(Error('missing'),{code:'ENOENT'});
 const fakefs={readFileSync(p){if(files.has(p))return files.get(p);throw missing();},writeFileSync:(p,s)=>files.set(p,String(s)),
  renameSync:(x,y)=>{files.set(y,files.get(x));files.delete(x);},statSync(p){if(files.has(p))return{};throw missing();}};
 class S{constructor(){this.register=(n,f)=>methods[n]=f;this.activityManager={complete:(x,o,cb)=>cb({})};
  this.call=(uri,p,cb)=>{calls.push({uri,p});cb({payload:{returnValue:!options.launchFails}});};}}
 vm.runInNewContext(fs.readFileSync('native/service/service.js','utf8'),{console,__dirname:'/service',require(n){
  if(n==='fs')return fakefs;if(n==='webos-service')return S;if(n==='./boot-state')return require('../native/service/boot-state');
  if(n==='./state-permissions')return()=>true;if(n==='./app-inventory')return()=>Promise.resolve([]);throw Error(n);}});
 function invoke(name,payload={}){let reply;a.ok(methods[name],'missing method '+name);methods[name]({payload,respond:r=>reply=r});return reply;}
 return {invoke,calls,launches:()=>calls.filter(c=>c.uri===LAUNCH),state:()=>JSON.parse(files.get(STATE)||'null')};
}

{ const s=service({enabled:true,schema:3,boot:'previous'});
 s.invoke('tick',{$activity:{activityId:1}});s.invoke('tick',{});
 a.equal(s.launches().length,0,'the boot activity never launches Helper');
 a.equal(s.state().boot,'previous','the boot activity does not claim the boot');
}
console.log('PASS: periodic boot activity no longer launches Helper over the current app');

a.equal(service({enabled:true,schema:3,boot:'previous'}).invoke.length>=1,true);
{ let threw=false;try{service(null).invoke('launcherShown',{});}catch(e){threw=true;}
 a.ok(threw,'launcherShown is gone: webOS denies the launcher calls to this service');}
console.log('PASS: no launcher-only method remains');
