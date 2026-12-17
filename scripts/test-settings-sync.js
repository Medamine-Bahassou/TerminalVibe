// A settings change must reach disk before Electron tells the main window to read it.
const assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),vm=require('vm');
const source=fs.readFileSync(path.join(__dirname,'../app.js'),'utf8');
const save=source.slice(source.indexOf('  function _sigSettings()'),source.indexOf('  async function restoreState()'));
(async()=>{
  let complete,writes=0,notifications=0,disk={showWsProcs:false},observed;
  const live={workspaces:[{id:'live-workspace',layout:{id:'live-layout'}}],folders:[{id:'folder'}],sideOrder:[{type:'ws',id:'live-workspace'}]};
  const context=vm.createContext({
    clearTimeout,setTimeout,
    _profileSwitching:false,SETTINGS_ONLY:true,STATE_KEY:'test-state',_sigValue:v=>JSON.stringify(v),
    currentThemeName:'dark',currentColorScheme:'dark',currentFontSize:13,currentFontFamily:'mono',customFonts:{},
    currentLineHeight:1.2,currentCursorStyle:'block',currentCursorBlink:true,currentScrollback:1000,
    animationsEnabled:true,_lowMem:false,settingsCategory:'appearance',pinnedCollapsed:false,sidebarMode:'normal',showWsProcs:true,hideEmails:true,
    notifyOnCommandFinish:false,notificationSound:true,terminalLinkTarget:'tab',threadSettings:{harness:'',folder:'scratch',titles:'agent'},backgroundMode:'none',globalBackgroundImage:null,backgroundOpacity:0,chatBackgroundImage:'',chatBackgroundOpacity:0.85,
    customShortcuts:{},searchEngine:'google',customSearchUrl:'',defaultTerminalPath:'',defaultShell:'',
    localStorage:{getItem:()=>JSON.stringify(live)},
    persistStateToStorage:state=>{writes++;return new Promise(resolve=>{complete=()=>{disk=state;resolve();};});},
    window:{electronAPI:{settingsChanged:()=>{notifications++;observed=disk.showWsProcs;}}},
  });
  vm.runInContext(save,context);
  const pending=context._flushSaveStateNow();
  assert.equal(writes,1,'A settings change must issue one state write');
  assert.equal(notifications,0,'Do not notify while image/state persistence is still pending');
  assert.equal(disk.showWsProcs,false);
  complete();await pending;
  assert.equal(notifications,1);assert.equal(observed,true,'Main window must observe the new process visibility setting');
  assert.equal(JSON.stringify(disk.workspaces),JSON.stringify(live.workspaces),'Settings must preserve live workspace state');
  context.showWsProcs=false;
  context.persistStateToStorage=()=>Promise.reject(Error('Disk write failed'));
  await assert.rejects(context._flushSaveStateNow(),/Disk write failed/);
  assert.equal(notifications,1,'Failed saves must not announce an unapplied setting');
  console.log('PASS: one settings write, notification after persistence, live workspace preservation and save-failure handling');
})().catch(error=>{console.error(error);process.exitCode=1;});
