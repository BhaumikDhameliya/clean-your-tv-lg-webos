// webOS 22 firmware 04.56.90 widens every Developer Mode app file to 0777 at
// boot. Helper cannot repair the packaged state directory (owned by 5999), so it
// keeps a private copy of the pairing key in a directory it owns and can repair.
// Model webOS identities over real temporary files: no privileged chown needed.
const a=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path'),vm=require('vm');
const source=fs.readFileSync(require.resolve('../app/state-permissions'),'utf8');
const HELPER=5941,KEY='{"key":"test-private-key"}';
function fixture(options={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cytv-keystore-')),state=path.join(root,'state'),key=path.join(state,'ssap-key.json');
 const store=path.join(state,'private'),stored=path.join(store,'ssap-key.json');
 fs.mkdirSync(state);fs.chmodSync(state,options.directoryMode||0o770);
 if(options.content!==null){fs.writeFileSync(key,options.content||KEY);fs.chmodSync(key,options.keyMode||0o640);}
 const owners=new Map([[state,{uid:5999,gid:5000}],[key,{uid:options.keyOwner||5470,gid:options.keyGroup||5000}]]),fds=new Map();
 const denied=()=>Object.assign(Error('denied'),{code:'EPERM'});
 function stat(p,s){return Object.assign(Object.create(s),owners.get(p)||{uid:HELPER,gid:5000});}
 const io=Object.assign({},fs,{
  openSync(p,...args){const fd=fs.openSync(p,...args);fds.set(fd,p);return fd;},
  closeSync(fd){fds.delete(fd);return fs.closeSync(fd);},
  fstatSync(fd){return stat(fds.get(fd),fs.fstatSync(fd));},
  lstatSync(p){return stat(p,fs.lstatSync(p));},
  fchmodSync(fd,mode){if(io.fstatSync(fd).uid!==HELPER)throw denied();fs.fchmodSync(fd,mode);},
  fchownSync(fd,uid,gid){if(io.fstatSync(fd).uid!==HELPER||gid!==5000)throw denied();owners.set(fds.get(fd),{uid,gid});},
  renameSync(from,to){fs.renameSync(from,to);owners.set(to,owners.get(from)||{uid:HELPER,gid:5000});owners.delete(from);}
 });
 const sandbox={module:{exports:{}},Buffer,process:{getuid:()=>HELPER,getgid:()=>5000,getgroups:()=>[5000]},require:n=>n==='fs'?io:require(n)};
 vm.runInNewContext(source,sandbox);const logs=[];
 return {state,key,store,stored,owners,logs,
  read(){return JSON.parse(JSON.stringify(sandbox.module.exports.readKey(state,x=>logs.push(x))));},
  legacy(){return sandbox.module.exports(state,x=>logs.push(x));},
  bootWidens(){for(const p of [state,store,stored,key])if(fs.existsSync(p))fs.chmodSync(p,0o777);},
  close(){fs.rmSync(root,{recursive:true,force:true});}};
}
function test(name,options,check){const f=fixture(options);try{check(f);a.equal(JSON.stringify(f.logs).includes('test-private-key'),false,'key never logged');console.log('PASS: '+name);}finally{f.close();}}
const mode=p=>fs.statSync(p).mode&0o7777;

test('safe packaged state imports the pushed key into a Helper-owned private store',{},f=>{
 a.deepEqual(f.read(),{ok:true,key:'test-private-key'});
 a.equal(mode(f.store),0o700);a.deepEqual(f.owners.get(f.store)||{uid:HELPER,gid:5000},{uid:HELPER,gid:5000});
 a.equal(mode(f.stored),0o600);a.equal(fs.readFileSync(f.stored,'utf8'),KEY);
 a.ok(fs.existsSync(f.key),'shared key stays for the inventory service');
 a.deepEqual(fs.readdirSync(f.store),['ssap-key.json'],'no staging files left');
});
test('after boot widens every mode, the private store is repaired and used',{},f=>{
 f.read();f.bootWidens();
 a.equal(f.legacy(),false,'legacy check still refuses the world-writable shared directory');
 a.deepEqual(f.read(),{ok:true,key:'test-private-key'});
 a.equal(mode(f.store),0o700);a.equal(mode(f.stored),0o600);a.equal(mode(f.state),0o777,'shared directory is not ours to repair');
 a.ok(f.logs.some(l=>l.event==='state-permissions-warning'&&l.reason==='unsafe-directory-mode'));
});
// A reinstall keeps the boot-widened 0777 state directory, which Helper cannot repair.
test('after a reinstall, the key the developer shell pushed seeds the private copy',{directoryMode:0o777},f=>{
 a.deepEqual(f.read(),{ok:true,key:'test-private-key'});
 a.equal(mode(f.store),0o700);a.equal(mode(f.stored),0o600);a.equal(fs.readFileSync(f.stored,'utf8'),KEY);
 a.equal(mode(f.state),0o777,'the shared directory is still not repaired');
});
test('a world-writable shared directory never supplies a boot-widened key',{directoryMode:0o777,keyMode:0o777},f=>{
 a.deepEqual(f.read(),{ok:false,reason:'state-permissions'});a.equal(fs.existsSync(f.store),false);
});
test('a world-writable shared directory never supplies a group-writable key',{directoryMode:0o777,keyMode:0o660},f=>{
 a.deepEqual(f.read(),{ok:false,reason:'state-permissions'});a.equal(fs.existsSync(f.store),false);
});
test('a world-writable shared directory never supplies a key from outside the shared group',{directoryMode:0o777,keyGroup:6000},f=>{
 a.deepEqual(f.read(),{ok:false,reason:'state-permissions'});a.equal(fs.existsSync(f.store),false);
});
// Same trust as the existing check, which accepts any key owner in a 0770 shared-group directory.
test('any owner in the shared group may supply the key, as the existing check allows',{directoryMode:0o777,keyOwner:5580},f=>{
 a.deepEqual(f.read(),{ok:true,key:'test-private-key'});
});
test('a symlinked shared key in a world-writable directory is refused',{directoryMode:0o777},f=>{
 const elsewhere=f.state+'/../elsewhere.json';fs.renameSync(f.key,elsewhere);fs.symlinkSync(elsewhere,f.key);f.owners.set(elsewhere,{uid:5470,gid:5000});
 a.deepEqual(f.read(),{ok:false,reason:'state-permissions'});a.equal(fs.existsSync(f.store),false);
});
test('a hard-linked shared key in a world-writable directory is refused',{directoryMode:0o777},f=>{
 fs.linkSync(f.key,f.state+'/../linked.json');
 a.deepEqual(f.read(),{ok:false,reason:'state-permissions'});a.equal(fs.existsSync(f.store),false);
});
test('re-pairing after a boot refreshes the private copy from the newly pushed key',{},f=>{
 f.read();f.bootWidens();fs.unlinkSync(f.key);fs.writeFileSync(f.key,'{"key":"newer-key"}');fs.chmodSync(f.key,0o640);
 a.deepEqual(f.read(),{ok:true,key:'newer-key'});a.equal(fs.readFileSync(f.stored,'utf8'),'{"key":"newer-key"}');
});
test('no pairing anywhere is reported as missing even in a world-writable directory',{directoryMode:0o777,content:null},f=>{
 a.deepEqual(f.read(),{ok:false,reason:'missing-pairing-key'});a.equal(fs.existsSync(f.store),false);
});
test('re-pairing while the shared directory is safe refreshes the private copy',{},f=>{
 f.read();fs.writeFileSync(f.key,'{"key":"newer-key"}');
 a.deepEqual(f.read(),{ok:true,key:'newer-key'});a.equal(fs.readFileSync(f.stored,'utf8'),'{"key":"newer-key"}');
});
test('missing pairing is reported as missing, not as a permission failure',{content:null},f=>{
 a.deepEqual(f.read(),{ok:false,reason:'missing-pairing-key'});
});
test('a private store owned by someone else is rejected',{},f=>{
 f.read();f.bootWidens();f.owners.set(f.store,{uid:6000,gid:5000});
 a.deepEqual(f.read(),{ok:false,reason:'state-permissions'});
});
test('a private key owned by someone else is rejected',{},f=>{
 f.read();f.bootWidens();f.owners.set(f.stored,{uid:6000,gid:5000});
 a.deepEqual(f.read(),{ok:false,reason:'state-permissions'});
});
test('a symlinked private store is rejected',{},f=>{
 f.read();f.bootWidens();const other=f.store+'-other';fs.renameSync(f.store,other);fs.symlinkSync(other,f.store);
 a.deepEqual(f.read(),{ok:false,reason:'state-permissions'});
});
test('a hard-linked private key is rejected',{},f=>{
 f.read();f.bootWidens();fs.linkSync(f.stored,f.store+'/../linked-key');
 a.deepEqual(f.read(),{ok:false,reason:'state-permissions'});
});
test('invalid stored key content is rejected',{},f=>{
 f.read();f.bootWidens();fs.writeFileSync(f.stored,'not json');
 a.deepEqual(f.read(),{ok:false,reason:'state-permissions'});
});
