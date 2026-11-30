// Usernames learned from home paths get a blur decoration in a real xterm, including in TUIs
// (Claude Code) and on prompts printed after one exits. What the user types stays unblurred.
const fs=require('fs'),path=require('path');
if(!process.versions.electron) {
  const result=require('child_process').spawnSync(require('electron'),[__filename,'--no-sandbox'],{stdio:'inherit',env:{...process.env,ELECTRON_RUN_AS_NODE:''}});
  process.exit(result.status??1);
}
const {app,BrowserWindow}=require('electron');
setTimeout(()=>app.exit(1),20000);
app.whenReady().then(async()=>{
  const win=new BrowserWindow({show:false,width:1000,height:600,webPreferences:{offscreen:true,backgroundThrottling:false}});
  await win.loadURL('about:blank');
  const root=path.join(__dirname,'..');
  await win.webContents.insertCSS(fs.readFileSync(path.join(root,'vendor/xterm/xterm.css'),'utf8'));
  await win.webContents.insertCSS(fs.readFileSync(path.join(root,'workspace.css'),'utf8'));
  await win.webContents.executeJavaScript(fs.readFileSync(path.join(root,'vendor/xterm/xterm.js'),'utf8'));
  const src=fs.readFileSync(path.join(root,'app.js'),'utf8');
  const cut=(a,b)=>src.slice(src.indexOf(a),src.indexOf(b));
  const learn=cut('  // Learn usernames from home','  function terminalTabLabel(');
  const termRow=cut('  function termRow(','  // Join terminal rows');
  const blur=cut('  const EMAIL_RE =','  // opts: { cwd, cmd, label }');
  try {
    console.log(await win.webContents.executeJavaScript(`(async()=>{
      const check=(ok,m)=>{if(!ok)throw Error(m);};
      const frame=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));
      const threadSettings={usernames:'blur'}; let hideEmails=true;
      const refreshTerminalTabLabels=()=>{}, _extractOSC7CwdStr=()=>'';
      document.body.classList.add('blur-work-usernames');
      ${learn}
      ${termRow}
      ${blur}
      const host=document.createElement('div');host.style.cssText='width:960px;height:400px';document.body.append(host);
      const term=new Terminal({allowProposedApi:true,cols:110,rows:12});
      blurTermEmails(term);
      term.open(host);
      const write=s=>new Promise(r=>term.write(s,r));
      // Blurred cells per row, read from the rendered decorations.
      const blurredRows=async()=>{
        await frame();
        const h=term._core._renderService.dimensions.css.cell.height;
        return [...host.querySelectorAll('.term-user-blur')].filter(e=>e.style.display!=='none')
          .map(e=>Math.round(parseFloat(e.style.top)/h)).sort((a,b)=>a-b);
      };
      const PROMPT='PS Microsoft.PowerShell.Core\\\\FileSystem::\\\\\\\\wsl.localhost\\\\Ubuntu\\\\home\\\\med\\\\.test\\\\TerminalVibe> ';
      const type=async s=>{ for(const ch of s){ term._core.coreService.triggerDataEvent(ch,true); if(ch!=='\\r') await write(ch); } };
      // Background tabs at startup: output arrives before the terminal is shown, or before it is opened.
      for (const openFirst of [true,false]) {
        const box=document.createElement('div');box.style.cssText='width:960px;height:200px;display:none';document.body.append(box);
        const bg=new Terminal({allowProposedApi:true,cols:110,rows:5});
        blurTermEmails(bg);
        if (openFirst) bg.open(box);
        await new Promise(r=>bg.write(PROMPT,r));await frame();
        if (!openFirst) bg.open(box);
        box.style.display='';bg.refresh(0,bg.rows-1);await frame();await frame();
        const els=[...box.querySelectorAll('.term-user-blur')].filter(e=>e.style.display!=='none'&&parseFloat(e.style.width)>0);
        check(els.length===1,(openFirst?'hidden':'unopened')+' tab shown later must blur its username, got '+els.length+' '+[...box.querySelectorAll('.term-user-blur')].map(e=>e.style.cssText));
        check(!bg.element.classList.contains('privacy-pending'),'shown tab must not stay hidden (privacy-pending)');
        bg.dispose();box.remove();
      }
      await write(PROMPT);
      check((await blurredRows()).join()==='0','prompt username blurred, got '+(await blurredRows()));
      // ↑ recalls a command from history: the user's own input, not blurred. Ctrl+U clears it again.
      term._core.coreService.triggerDataEvent('\\x1b[A',true); await write('cd /home/med/x');
      check((await blurredRows()).join()==='0','history-recalled username not blurred, got '+(await blurredRows()));
      term._core.coreService.triggerDataEvent('\\x15',true); await write('\\r'+PROMPT+'\\x1b[K');
      await type('claude\\r'); await write('\\r\\n');
      // ConPTY and Claude query the terminal: xterm answers through onData while the cursor sits anywhere.
      await write('\\x1b[6n\\x1b[c\\x1b[?1004h\\x1b[I');
      term._core.coreService.triggerDataEvent('\\x1b[I',false);
      // Claude Code banner, drawn in place over the screen.
      await write('\\x1b[2J\\x1b[H');
      term._core.coreService.triggerDataEvent('\\x1b[1;1R',false);
      await write('\\x1b[1;1H Claude Code v2.1.332\\r\\n Opus 5.5 with low effort\\r\\n \\\\\\\\wsl.localhost\\\\Ubuntu\\\\home\\\\med\\\\.test\\\\TerminalVibe\\r\\n\\r\\n> ');
      check((await blurredRows()).includes(2),'banner path username blurred, got '+(await blurredRows()));
      await type('hi');
      check((await blurredRows()).includes(2),'banner stays blurred while typing in the TUI, got '+(await blurredRows()));
      // Claude exits: its frame is erased and PowerShell prints prompts on the rows it used.
      await write('\\x1b[1;1H\\x1b[J'+PROMPT);
      await type('claude\\r'); await write('\\r\\n'+PROMPT);
      await type('ls\\r'); await write('\\r\\n'+PROMPT);
      const rows=await blurredRows();
      check(rows.join()==='0,1,2','every prompt after exit blurred, got '+rows);
      // Typing the username yourself is not blurred.
      await type('cd med');
      check((await blurredRows()).join()==='0,1,2','typed username not blurred, got '+(await blurredRows()));
      // Alternate screen TUI.
      await write('\\r\\n\\x1b[?1049h\\x1b[H\\x1b[2J \\\\\\\\wsl.localhost\\\\Ubuntu\\\\home\\\\med\\\\.test');
      term._core.coreService.triggerDataEvent('\\x1b[1;1R',false);
      check((await blurredRows()).join()==='0','alt-screen username blurred, got '+(await blurredRows()));
      return 'PASS: terminal usernames blur in TUIs, after a TUI exits, and not in typed input';
    })()`));
    app.exit(0);
  } catch(e){ console.error('FAIL:',e.message); app.exit(1); }
});
