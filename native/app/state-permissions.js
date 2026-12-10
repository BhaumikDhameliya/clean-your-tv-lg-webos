'use strict';
// Keep the shared paths: the controller and inventory service have different UIDs.
var check=module.exports=function(directory,log){
 var fs=require('fs'),c=fs.constants||require('constants'),directoryFd,directoryStat;
 var uid=process.getuid(),groups=process.getgroups();
 if(groups.indexOf(process.getgid())===-1)groups.push(process.getgid());
 function report(target,e,warning){
  if(log)log({event:warning?'state-permissions-warning':'state-permissions-error',target:target,reason:e.code||e.message});
 }
 function same(a,b){return a.dev===b.dev&&a.ino===b.ino;}
 function open(path,isDirectory){
  var fd=fs.openSync(path,c.O_RDONLY|c.O_NOFOLLOW|c.O_NONBLOCK);
  var s=fs.fstatSync(fd);
  if(isDirectory?!s.isDirectory():!s.isFile()){fs.closeSync(fd);throw Error('unsafe-type');}
  return fd;
 }
 function checkDirectory(){
  var s=fs.lstatSync(directory);
  if(!s.isDirectory()||!same(s,directoryStat))throw Error('directory-changed');
  // Packaged state is prisoner:jailer (5999:5000); own directories support tests.
  if(s.uid!==uid&&!(s.uid===5999&&s.gid===5000))throw Error('untrusted-directory-owner');
  if(groups.indexOf(s.gid)===-1)throw Error('unshared-directory-group');
  if((s.mode&0o7000)||(s.mode&0o002))throw Error('unsafe-directory-mode');
  return s;
 }
 function replaceKey(path,fd,before){
  var staged,stagedFd,created=false;
  try{
   if(before.gid!==directoryStat.gid||groups.indexOf(before.gid)===-1)throw Error('unshared-key-group');
   if(before.nlink!==1||before.size>65536)throw Error('unsafe-key');
   var bytes=fs.readFileSync(fd),key;
   try{key=JSON.parse(bytes.toString('utf8'));}catch(ignore){throw Error('invalid-key');}
   if(!key||typeof key.key!=='string'||!key.key)throw Error('invalid-key');
   checkDirectory();
   staged=directory+'/.ssap-key-'+require('crypto').randomBytes(12).toString('hex');
   stagedFd=fs.openSync(staged,c.O_WRONLY|c.O_CREAT|c.O_EXCL|c.O_NOFOLLOW,0o600);
   created=true;
   var offset=0;
   while(offset<bytes.length){var n=fs.writeSync(stagedFd,bytes,offset,bytes.length-offset);if(n<=0)throw Error('short-write');offset+=n;}
   if(fs.fstatSync(stagedFd).gid!==before.gid)fs.fchownSync(stagedFd,uid,before.gid);
   fs.fchmodSync(stagedFd,0o640);
   var s=fs.fstatSync(stagedFd);
   if(s.uid!==uid||s.gid!==before.gid||(s.mode&0o7777)!==0o640)throw Error('replacement-permissions');
   fs.fsyncSync(stagedFd);
   // Reject changes observed during staging; setup should run with helper stopped.
   var current=fs.lstatSync(path);
   if(!same(current,before)||current.size!==before.size||
      current.mtime.getTime()!==before.mtime.getTime()||current.ctime.getTime()!==before.ctime.getTime())throw Error('key-changed');
   checkDirectory();
   fs.renameSync(staged,path);staged=null;
   if(log)log({event:'state-permissions-replaced',target:'ssap-key.json'});
  }finally{
   if(stagedFd!==undefined)fs.closeSync(stagedFd);
   if(staged&&created)fs.unlinkSync(staged);
  }
 }
 function repair(name,mode,required){
  var fd,found=false,path=directory+'/'+name;
  try{
   fd=open(path,false);found=true;var before=fs.fstatSync(fd);
   if((before.mode&0o7777)!==mode){
    try{fs.fchmodSync(fd,mode);}catch(e){
     if(!required||(e.code!=='EPERM'&&e.code!=='EACCES'))throw e;
     replaceKey(path,fd,before);
     fs.closeSync(fd);fd=undefined;fd=open(path,false);
    }
   }
   var after=fs.fstatSync(fd);
   if((after.mode&0o7777)!==mode)throw Error('mode-mismatch');
   if(required&&after.gid!==directoryStat.gid)throw Error('unshared-key-group');
   return true;
  }catch(e){
   if(!found&&e.code==='ENOENT')return true; // Consumers report missing pairing separately.
   report(name,e,!required);return !required;
  }finally{if(fd!==undefined)fs.closeSync(fd);}
 }
 try{
  directoryFd=open(directory,true);directoryStat=fs.fstatSync(directoryFd);
  if((directoryStat.mode&0o7777)!==0o770){
   try{fs.fchmodSync(directoryFd,0o770);}catch(e){
    if(e.code!=='EPERM'&&e.code!=='EACCES')throw e;
    checkDirectory();report('directory',e,true);
   }
  }
  checkDirectory();
  var keyOK=repair('ssap-key.json',0o640,true);
  repair('apps.json',0o644,false);
  return keyOK;
 }catch(e){report('directory',e,false);return false;}
 finally{if(directoryFd!==undefined)fs.closeSync(directoryFd);}
};

// webOS 22 firmware 04.56.90 Developer Mode widens every app file to 0777 at boot,
// and a reinstall keeps that directory. Helper cannot repair the packaged state
// directory (owned by 5999), so it keeps a copy of the pairing key in a directory
// it owns. Nothing in the shared directory is changed while it fails the check
// above: the pushed key is only read, through a handle, and only if it belongs to
// the shared group and only its owner can write it. The check above trusts any
// key owner in a shared-group directory, so this keeps the same trust.
check.readKey=function(directory,log){
 var fs=require('fs'),c=fs.constants||require('constants'),uid=process.getuid();
 var store=directory+'/private',stored=store+'/ssap-key.json';
 function warn(target,e){if(log)log({event:'state-permissions-warning',target:target,reason:e.code||e.message});}
 function parse(bytes){var k;try{k=JSON.parse(bytes.toString('utf8'));}catch(ignore){throw Error('invalid-key');}
  if(!k||typeof k.key!=='string'||!k.key)throw Error('invalid-key');return k.key;}
 function sharedGroup(){
  var groups=process.getgroups(),gid=fs.lstatSync(directory).gid;
  if(groups.indexOf(process.getgid())===-1)groups.push(process.getgid());
  return groups.indexOf(gid)>=0?gid:-1;
 }
 function readFile(path,how){
  var fd=fs.openSync(path,c.O_RDONLY|c.O_NOFOLLOW|c.O_NONBLOCK);
  try{
   var s=fs.fstatSync(fd);
   if(!s.isFile()||s.nlink!==1||s.size>65536)throw Error('unsafe-key');
   if(how==='own'){if(s.uid!==uid)throw Error('untrusted-key-owner');if((s.mode&0o7777)!==0o600)fs.fchmodSync(fd,0o600);}
   if(how==='pushed'){if(s.gid!==sharedGroup())throw Error('unshared-key-group');if(s.mode&0o7022)throw Error('unsafe-key-mode');}
   var bytes=fs.readFileSync(fd);return {bytes:bytes,key:parse(bytes)};
  }finally{fs.closeSync(fd);}
 }
 function openStore(create){
  if(create){try{fs.mkdirSync(store,0o700);}catch(e){if(e.code!=='EEXIST')throw e;}}
  var fd=fs.openSync(store,c.O_RDONLY|c.O_NOFOLLOW|c.O_NONBLOCK|(c.O_DIRECTORY||0));
  try{
   var s=fs.fstatSync(fd);
   if(!s.isDirectory())throw Error('unsafe-type');
   if(s.uid!==uid)throw Error('untrusted-store-owner');
   if((s.mode&0o7777)!==0o700)fs.fchmodSync(fd,0o700);
   return {fd:fd,stat:s};
  }catch(e){fs.closeSync(fd);throw e;}
 }
 function unchanged(dir){var s=fs.lstatSync(store);if(!s.isDirectory()||s.dev!==dir.stat.dev||s.ino!==dir.stat.ino)throw Error('store-changed');}
 function save(bytes){
  var dir=openStore(true),staged=null,fd;
  try{
   try{if(readFile(stored,'own').bytes.equals(bytes))return;}catch(ignore){}
   staged=store+'/.ssap-key-'+require('crypto').randomBytes(12).toString('hex');
   fd=fs.openSync(staged,c.O_WRONLY|c.O_CREAT|c.O_EXCL|c.O_NOFOLLOW,0o600);
   var offset=0;
   while(offset<bytes.length){var n=fs.writeSync(fd,bytes,offset,bytes.length-offset);if(n<=0)throw Error('short-write');offset+=n;}
   fs.fchmodSync(fd,0o600);
   var s=fs.fstatSync(fd);if(s.uid!==uid||(s.mode&0o7777)!==0o600)throw Error('replacement-permissions');
   fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
   unchanged(dir);fs.renameSync(staged,stored);staged=null;
   if(log)log({event:'state-key-stored'});
  }finally{
   if(fd!==undefined)fs.closeSync(fd);
   if(staged)try{fs.unlinkSync(staged);}catch(ignore){}
   fs.closeSync(dir.fd);
  }
 }
 var sharedLogs=[],shared=check(directory,function(x){sharedLogs.push(x);}),current=null,pushedMissing=false;
 if(shared)sharedLogs.forEach(function(x){if(log)log(x);});
 else sharedLogs.forEach(function(x){if(log)log({event:'state-permissions-warning',target:x.target,reason:x.reason});});
 try{current=readFile(directory+'/ssap-key.json',shared?'shared':'pushed');}
 catch(e){if(e.code==='ENOENT')pushedMissing=true;else warn('ssap-key.json',e);}
 if(current){
  try{save(current.bytes);}catch(e){warn('private-key',e);}
  return {ok:true,key:current.key};
 }
 var dir;
 try{
  dir=openStore(false);var copy=readFile(stored,'own');unchanged(dir);
  return {ok:true,key:copy.key};
 }catch(e){
  if(e.code==='ENOENT'&&pushedMissing)return {ok:false,reason:'missing-pairing-key'};
  if(log)log({event:'state-permissions-error',target:'private-key',reason:e.code||e.message});
  return {ok:false,reason:'state-permissions'};
 }finally{if(dir)fs.closeSync(dir.fd);}
};
