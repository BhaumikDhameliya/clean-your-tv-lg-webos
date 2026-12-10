'use strict';
var fs=require('fs'),cp=require('child_process'),policy=require('./runtime-policy');
function monotonic(){var t=process.hrtime();return t[0]*1000+t[1]/1e6;}
var root='/media/developer/apps/usr/palm/applications/com.local.nativehome';
var data=root+'/state';
// nativeHomeBoot: the launcher asks for the boot start (webOS denies it calls to our service).
var launchParams=JSON.parse(process.argv[2]||'{}'),bootStart=launchParams.nativeHomeBoot===true,automatic=launchParams.nativeHomeAuto===true||bootStart;
function block(){fs.writeFileSync(data+'/blocked','stopped',{mode:420});}
require('./state-permissions')(data,function(x){console.error(JSON.stringify(x));});
if(automatic&&fs.existsSync(data+'/blocked'))process.exit(0);
var logPath=data+'/controller.log', pidPath=data+'/controller.pid';
fs.writeFileSync(pidPath,String(process.pid));fs.writeFileSync(logPath,'');
function log(x){fs.appendFileSync(logPath,JSON.stringify(Object.assign({time:Date.now()},x))+'\n');}
process.on('uncaughtException',function(e){try{block();}catch(ignore){}log({error:String(e)});if(child)child.stdin.end();var left=2;function done(){if(--left===0)process.exit(2);}disableBoot(done);setTimeout(done,2500);});
var Service=require('/usr/lib/node_modules/webos-service');
var service=new Service('com.local.nativehome');
service.activityManager.create('native-home-controller',function(){});
if(!automatic){try{fs.unlinkSync(data+'/blocked');}catch(e){if(e.code!=='ENOENT')throw e;}}
var lastForeground=null,shouldResumeLaunch=require('./resume-policy');
var child,ready=false,stopping=false,lastAck=monotonic(),buffer='',lastCommand='',launching=false,resumePendingUntil=0;
var resumeGuardUntil=0,resumeRetries=0,lgHomeSince=null,lastLaunchSettledAt=0;
function cancelResume(){resumePendingUntil=0;resumeGuardUntil=0;lgHomeSince=null;}
// Standby can freeze this controller and its relay together while CLOCK_MONOTONIC
// keeps running. A long gap between our own 400 ms ticks means we were frozen too,
// so a relay timeout (exit 20) on waking is not a stalled controller. Bounded.
var FROZEN_MS=1500,lastTickAt=monotonic(),frozenAt=0,freezeRestarts=[],readyAt=0;
function frozenRecently(now){return now-lastTickAt>FROZEN_MS||(frozenAt>0&&now-frozenAt<5000);}
// Only a relay that dies within a minute of starting counts toward the limit.
function allowFreezeRestart(now){if(now-readyAt>60000)freezeRestarts=[];freezeRestarts=freezeRestarts.filter(function(t){return now-t<600000;});if(freezeRestarts.length>=3)return false;freezeRestarts.push(now);return true;}
// The boot service cannot see the stop flag on every TV, so a stop also switches off boot start.
// Wait up to 10 s: the service may need a cold start, and exiting first drops the call.
function disableBoot(done){var settled=false,deadline=setTimeout(function(){log({event:'boot-start-disable-timeout'});fin();},10000);function fin(){if(settled)return;settled=true;clearTimeout(deadline);if(done)done();}
 try{service.call('luna://com.local.nativehome.service/disable',{},function(m){log({event:'boot-start-disabled',result:!!(m.payload&&m.payload.returnValue)});fin();});}catch(e){fin();}}
log({event:'start',pid:process.pid,uid:process.getuid(),automatic:automatic});
fs.writeFileSync(data+'/control.json','{}',{mode:432});fs.chmodSync(data+'/control.json',432);
function launch(id,done){var settled=false;var deadline=setTimeout(function(){if(settled)return;settled=true;lastLaunchSettledAt=monotonic();log({event:'launch-timeout',id:id});if(done)done(false);},3000);service.call('luna://com.webos.applicationManager/launch',{id:id},function(m){if(settled)return;settled=true;lastLaunchSettledAt=monotonic();clearTimeout(deadline);log({event:'launch',id:id,result:m.payload});if(done)done(m.payload&&m.payload.returnValue===true);});}
var visitingLG=false,suppressReturnUntil=0;
function visitLG(done){
 if(visitingLG){if(done)done(false);return;}
 visitingLG=true;cancelResume();suppressReturnUntil=monotonic()+7000;
 var deadline=monotonic()+3500;
 function open(){
  if(launching&&monotonic()<deadline){setTimeout(open,50);return;}
  if(launching||stopping){visitingLG=false;if(done)done(false);return;}
  if(screenPolicy)screenPolicy.reset();
  launch('com.webos.app.home',function(ok){visitingLG=false;if(done)done(ok);});
 }
 open();
}
var homeControl=require('./home-control')(fs,data,function(enabled){
 cancelResume();if(screenPolicy)screenPolicy.reset();
 if(child)child.stdin.write(enabled?'E':'D');
},visitLG);
var lastHomeRequest='';
function readHomeRequest(){
 var request;
 try{request=JSON.parse(fs.readFileSync(data+'/home-request.json','utf8'));}catch(e){return;}
 if(!request||typeof request.id!=='string'||!/^[a-f0-9]{32}$/.test(request.id)||request.id===lastHomeRequest)return;
 lastHomeRequest=request.id;
 if(typeof request.expires!=='number'||request.expires<Date.now()||request.expires>Date.now()+6000)return;
 function respond(result){
  result.id=request.id;
  try{fs.writeFileSync(data+'/home-response.tmp',JSON.stringify(result),{mode:432});fs.chmodSync(data+'/home-response.tmp',432);fs.renameSync(data+'/home-response.tmp',data+'/home-response.json');}catch(e){log({event:'home-response-error',error:String(e)});}
 }
 try{
  if(request.method==='homeStatus')respond({returnValue:true,enabled:homeControl.enabled()});
  else if(request.method==='setHomeControl'){homeControl.set(request.enabled);respond({returnValue:true,enabled:homeControl.enabled()});}
  else if(request.method==='openLGHome')visitLG(function(ok){respond({returnValue:ok});});
  else respond({returnValue:false,errorText:'Invalid Home request'});
 }catch(e){respond({returnValue:false,errorText:String(e)});}
}
function finish(code,signal){if(stopping)return;
 var exitNow=monotonic();
 if(code===20&&!signal&&ready&&frozenRecently(exitNow)&&allowFreezeRestart(exitNow)){
  // The relay already released and ungrabbed the remote, and wrote the stop flag, before exiting.
  log({event:'worker-exit',code:code,signal:signal});log({event:'worker-restart',reason:'frozen',restarts:freezeRestarts.length});
  try{fs.unlinkSync(data+'/blocked');}catch(e){if(e.code!=='ENOENT')log({event:'unblock-error',error:String(e)});}
  child=null;ready=false;buffer='';start();return;
 }
 stopping=true;if(screenWatch)screenWatch.close();clearInterval(timer);log({event:'worker-exit',code:code,signal:signal});
 var stopped=policy.shouldBlock(code,signal),bootOff=!stopped,waiting=null;
 if(stopped){fs.writeFileSync(data+'/blocked','stopped',{mode:420});disableBoot(function(){bootOff=true;if(waiting)waiting();});}
 function end(){try{fs.unlinkSync(pidPath);}catch(e){}function exit(){process.exit(code===22?0:(code||0));}if(!bootOff){waiting=exit;return;}exit();}
 // Let an already-issued custom-Home request settle before the final LG launch.
 var finishDeadline=monotonic()+3200;
 function cleaned(){if(code!==22){end();return;}
  if(launching&&monotonic()<finishDeadline){setTimeout(cleaned,50);return;}
  launch('com.webos.app.home',function(){setTimeout(end,300);});
 }
 if(ready){var c=cp.spawn(root+'/relay',['cleanup'],{stdio:'ignore'});c.on('exit',function(n){log({event:'cleanup',code:n});cleaned();});}else cleaned();
}
function start(){lastAck=monotonic();child=cp.spawn(root+'/relay',[],{stdio:['pipe','pipe','pipe']});log({event:'worker-start',pid:child.pid});child.stderr.on('data',function(b){log({stderr:String(b)});});child.on('error',function(e){log({error:String(e)});finish(1);});child.on('exit',finish);
 child.stdout.on('data',function(b){buffer+=b;var i;while((i=buffer.indexOf('\n'))>=0){var line=buffer.slice(0,i);buffer=buffer.slice(i+1);if(line==='P'){lastAck=monotonic();continue;}log({event:'worker',message:line});if(line==='BACK_DOWN'){cancelResume();screenPolicy.back(true,monotonic());}if(line==='BACK_UP')screenPolicy.back(false,monotonic());if(line==='HOME')screenPolicy.clearBack();if(line==='READY'){ready=true;readyAt=lastAck=monotonic();child.stdin.write(homeControl.enabled()?'E':'D');}if(line==='LGHOME'&&!stopping)visitLG();if(line==='HOME'&&homeControl.enabled()&&!visitingLG&&!stopping&&!launching){suppressReturnUntil=0;launching=true;launch('com.gathin.tvhome',function(ok){launching=false;if(!ok)child.stdin.end();});}}});
 child.stdin.on('error',function(){});
}
var timer=setInterval(function(){var tickNow=monotonic();
 if(tickNow-lastTickAt>FROZEN_MS){frozenAt=tickNow;lastAck=tickNow;log({event:'controller-frozen',ms:Math.round(tickNow-lastTickAt)});}
 lastTickAt=tickNow;if(stopping)return;readHomeRequest();try{var raw=fs.readFileSync(data+'/control.json','utf8');if(raw!==lastCommand){lastCommand=raw;var command=JSON.parse(raw);if(command.cmd==='startup-status')service.call('luna://com.local.nativehome.service/status',{},function(r){log({event:'startup-status',result:r.payload});});if(command.cmd==='stop'&&child)child.stdin.write('Q');if(command.cmd==='stall-worker'&&child)child.stdin.write('S');if(command.cmd==='stall-controller'){cp.spawn(root+'/resume',[String(process.pid)],{stdio:'ignore'});log({event:'simulate-controller-stall'});process.kill(process.pid,'SIGSTOP');}}}catch(e){}
 if(resumePendingUntil&&ready&&!launching&&!visitingLG&&homeControl.enabled()){
  var resumeDue=resumePendingUntil;resumePendingUntil=0;
  if(!shouldResumeLaunch(lastForeground)){log({event:'resume-already-foreground'});}
  else if(monotonic()<=resumeDue){launching=true;log({event:'resume-launch'});launch('com.gathin.tvhome',function(ok){launching=false;if(!ok)log({event:'resume-launch-failed'});});}
 }
 // A successful Luna reply only acknowledges the request. LG Home can win
 // later, including while a launch is in flight, so check the current level.
 var now=monotonic();
 if(resumeGuardUntil&&now>=resumeGuardUntil)cancelResume();
 if(resumeGuardUntil&&resumeRetries<2&&ready&&!launching&&!visitingLG&&homeControl.enabled()&&
    lastForeground==='com.webos.app.home'&&lgHomeSince!==null&&now-lgHomeSince>=1500&&now-lastLaunchSettledAt>=5000){
  resumeRetries++;launching=true;log({event:'resume-retry',attempt:resumeRetries});
  launch('com.gathin.tvhome',function(ok){launching=false;if(!ok)log({event:'resume-retry-failed'});});
 }
 if(child){if(policy.expired(lastAck,monotonic())){log({event:'worker-watchdog'});child.kill('SIGKILL');return;}child.stdin.write('P');}
},400);
setTimeout(function(){if(bootStart)return;if(!homeControl.enabled()){start();return;}launch('com.gathin.tvhome',function(ok){if(ok)start();else {block();disableBoot(function(){process.exit(3);});}});},automatic?0:1000);


process.on('exit',function(code){log({event:'controller-exit',code:code});});

// Boot start decides only after the service confirms: never take the remote or
// change the screen unless boot start is on and this boot has not started Helper.
// At power-on the first reply took 14.5 s (2026-12-10), so wait up to 60 s.
function quit(){try{fs.unlinkSync(pidPath);}catch(e){}process.exit(0);}
var bootDeadline=bootStart?setTimeout(function(){log({event:'boot-start-skipped',reason:'no-status'});quit();},60000):null;
service.call('luna://com.local.nativehome.service/status',{},function(m){
 log({event:'startup-status',result:m.payload});
 var p=m.payload;
 if(bootStart){
  clearTimeout(bootDeadline);
  var skip=!p||!p.returnValue||!p.state?'no-status':p.state.enabled!==true||p.state.schema!==3?'boot-start-off':p.state.boot===p.boot?'already-started':null;
  if(skip){log({event:'boot-start-skipped',reason:skip});quit();return;}
  service.call('luna://com.local.nativehome.service/enable',{},function(a){
   if(!a.payload||!a.payload.returnValue){log({event:'boot-start-skipped',reason:'claim-failed'});quit();return;}
   // The launcher was on screen when it asked; do not bring it forward again.
   log({event:'boot-start-claimed'});start();
  });
  return;
 }
 if(!p||!p.returnValue)return;
 // A manual start also claims this boot, or the launcher would start a second Helper.
 if(p.state&&p.state.enabled&&p.state.schema===3&&(automatic||p.state.boot===p.boot))return;
 service.call('luna://com.local.nativehome.service/enable',{},function(a){
  if(!a.payload||!a.payload.returnValue){log({event:'startup-arm-error',result:a.payload});return;}
  // Boot start now comes from the launcher. Remove the old 10-second boot timer;
  // only its creator (this app) can cancel it.
  service.call('luna://com.palm.activitymanager/cancel',{activityName:'com.local.nativehome.boot'},function(r){log({event:'startup-timer-removed',result:r.payload});});
 });
});

var powerPolicy=require('./power-policy')();
var watchedApps=[];try{watchedApps=JSON.parse(fs.readFileSync(data+'/apps.json','utf8'));if(!Array.isArray(watchedApps))watchedApps=[];}catch(e){}
var screenPolicy=require('./screen-policy')(watchedApps);
var screenWatch=require('./screen-watch')(data,log,function(id){
 if(id==='com.webos.app.home'){if(lgHomeSince===null)lgHomeSince=monotonic();}
 else {lgHomeSince=null;if(id&&id!=='com.webos.app.cpcover'&&id!=='com.gathin.tvhome')cancelResume();}
 lastForeground=id;log({event:'foreground',id:id});
 var exited=screenPolicy.next(id,monotonic());
 if(exited&&homeControl.enabled()&&!visitingLG&&monotonic()>suppressReturnUntil&&ready&&!stopping&&!launching){
  resumeGuardUntil=monotonic()+30000;resumeRetries=0;
  launching=true;log({event:'return-after-exit'});
  launch('com.gathin.tvhome',function(ok){launching=false;if(!ok)log({event:'return-after-exit-failed'});});
 }
},function(){lastForeground=null;lgHomeSince=null;screenPolicy.reset();},function(p){
 log({event:'power',state:p.state,processing:p.processing,onOff:p.onOff});
 if(p.onOff==='off'||p.state==='Active Standby'||p.state==='Suspend')cancelResume();
 if(powerPolicy.next(p)&&homeControl.enabled()&&!visitingLG&&!stopping){
  var now=monotonic();resumePendingUntil=now+10000;resumeGuardUntil=now+30000;resumeRetries=0;
  lgHomeSince=lastForeground==='com.webos.app.home'?now:null;
 }
});
