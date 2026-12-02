'use strict';
// Test-only preload. Bridge callers pass the isolated test root and validate
// each operation's home against it before launching the child.
const fs=require('node:fs'), path=require('node:path'), cp=require('node:child_process');
const root=process.env.AICM_ANTIGRAVITY_TEST_ROOT, artifacts=path.resolve(__dirname,'../../artifacts');
if(!root || !path.isAbsolute(root) || !fs.realpathSync.native(root).toLowerCase().startsWith((artifacts+path.sep).toLowerCase()))
  throw Error('Antigravity process fixture requires an isolated root in artifacts.');
const original=cp.spawnSync;
cp.spawnSync=function(file,args,options) {
  if(path.basename(file).toLowerCase()==='powershell.exe' && args?.includes('[Diagnostics.Process]::GetProcesses() | ForEach-Object { $_.ProcessName }'))
    return {status:0,stdout:'FixtureIdleProcess\n',stderr:''};
  return original.apply(this,arguments);
};
