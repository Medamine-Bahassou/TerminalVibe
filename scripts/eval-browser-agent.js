#!/usr/bin/env node
// A real model does real web tasks in the real app; the page's own state says whether each one was done right.
//   node scripts/eval-browser-agent.js [--driver pilot|worker|chat] [--model sonnet] [--effort low] [--runs 1] [--task regex] [--jobs 2] [--app <dir>] [--json out.json] [--trace]
// pilot = electron/browser-pilot.js, worker = a Claude Code process with the browser_* tools (what delegate_task browser:true was),
// chat = a chat's own agent with all TerminalVibe tools and rules: it decides itself whether it hands the job over.
// Costs model usage: not part of npm test.
const { spawn, spawnSync } = require('child_process'), http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf(n); return i === -1 ? d : argv[i + 1]; };
const root = path.resolve(opt('--app', path.join(__dirname, '..'))), driver = opt('--driver', 'pilot'), model = opt('--model', driver === 'worker' ? 'haiku' : 'sonnet');

// ── The sites. later(ms) stands for their servers; S is the state the check looks at. ──
const HEAD = `<meta charset=utf8><style>body{font:14px sans-serif;margin:12px}.row{padding:6px;border-bottom:1px solid #ddd}.pick{cursor:pointer}dialog{padding:16px}table{border-collapse:collapse}td,th{padding:4px 10px;border:1px solid #ccc}.col{display:inline-block;vertical-align:top;width:170px;min-height:260px;background:#eee;margin:4px;padding:6px}.card{background:#fff;padding:8px;margin:6px 0;cursor:grab}</style>
<script>const S=window.S={},$=q=>document.querySelector(q),later=(ms,f)=>new Promise(r=>setTimeout(()=>r(f&&f()),ms)),esc=s=>String(s).replace(/</g,'&lt;');</script>`;
const TASKS = {
  shop: {
    goal: 'Search for "lamp" and add the CHEAPEST lamp to the cart. Search for "desk" and add the MOST EXPENSIVE desk. Choose country Morocco, city Rabat. Press Place order. Report the order code.',
    check: `S.order==='Desk Walnut,Lamp Bergen|Rabat'`, answer: () => 'TV-4821',
    page: `<title>Shop</title><h2>Shop</h2><input id=q placeholder="Search products"><p id=cart>Cart: empty</p><div id=res></div><label>Country <select id=co><option value="">Choose<option>Morocco<option>Spain</select></label> <label>City <select id=ci><option value="">Choose a country first</select></label> <button id=po>Place order</button>
<script>const G={lamp:[['Lamp Oslo',49],['Lamp Bergen',31],['Lamp Turku',58]],desk:[['Desk Pine',210],['Desk Walnut',389],['Desk Birch',240]]},C={Morocco:['Casablanca','Rabat','Fes'],Spain:['Madrid','Sevilla']},cart=[];let t;
$('#q').oninput=()=>{clearTimeout(t);t=setTimeout(async()=>{$('#res').innerHTML='<i>Searching…</i>';await later(500);const l=G[$('#q').value.trim().toLowerCase().replace(/s$/,'')]||[];$('#res').innerHTML=l.length?l.map(([n,p])=>'<div class=row><b>'+n+'</b> <span>$'+p+'</span> <button>Add</button></div>').join(''):'No products found';document.querySelectorAll('#res button').forEach((b,i)=>b.onclick=async()=>{b.disabled=true;await later(500);cart.push(l[i][0]);$('#cart').textContent='Cart: '+cart.length+' item(s): '+cart.join(', ')})},250)};
$('#co').onchange=async()=>{await later(500);$('#ci').innerHTML='<option value="">Choose'+(C[$('#co').value]||[]).map(c=>'<option>'+c).join('')};
$('#po').onclick=async()=>{await later(600);S.order=[...cart].sort().join()+'|'+$('#ci').value;document.body.innerHTML='<h2>Thank you</h2><p>Order code: TV-4821</p>'}</script>`,
  },
  signup: {
    goal: 'Create an account for Nadia Berrada, nadia@example.com, phone 0612345678 (Morocco). Birth date: 17 March 1994. Plan: Team, with 12 seats, billed yearly. No newsletter. Finish the sign-up and report the member number.',
    check: `S.done&&S.phone==='+212612345678'&&S.birth==='1994-03-17'&&S.plan==='Team'&&S.seats==='12'&&S.yearly===true&&S.news===false&&S.name==='Nadia Berrada'&&S.email==='nadia@example.com'`, answer: () => 'M-7730',
    page: `<title>Sign up</title><div id=app></div><dialog id=cal><div id=calh></div><div id=cald></div></dialog><script>let y=2026,m=11;S.news=true;
const cal=()=>{$('#calh').innerHTML='<button aria-label="Previous year">«</button><button aria-label="Previous month">‹</button> <select id=yy aria-label=Year>'+Array.from({length:80},(_,i)=>'<option'+(2026-i===y?' selected':'')+'>'+(2026-i)).join('')+'</select> <b>'+['January','February','March','April','May','June','July','August','September','October','November','December'][m]+'</b> <button aria-label="Next month">›</button>';
 const b=$('#calh').querySelectorAll('button');b[0].onclick=()=>{y--;cal()};b[1].onclick=()=>{if(--m<0){m=11;y--}cal()};b[2].onclick=()=>{if(++m>11){m=0;y++}cal()};$('#yy').onchange=e=>{y=+e.target.value;cal()};
 $('#cald').innerHTML=Array.from({length:new Date(y,m+1,0).getDate()},(_,i)=>'<span class=pick style="display:inline-block;width:30px">'+(i+1)+'</span>').join('');[...$('#cald').children].forEach((d,i)=>d.onclick=()=>{S.birth=y+'-'+String(m+1).padStart(2,'0')+'-'+String(i+1).padStart(2,'0');$('#bd').textContent=S.birth;$('#cal').close()})};
const one=()=>{$('#app').innerHTML='<h2>Step 1 of 3: You</h2><input id=n placeholder="Full name"><br><input id=e placeholder="Email"><br><input id=p placeholder="Phone"><p id=err role=alert></p>Birth date: <button id=bd>Choose date</button><br><button id=nx>Continue</button>';$('#bd').onclick=()=>{cal();$('#cal').showModal()};
 $('#nx').onclick=async()=>{const p=$('#p').value.replace(/\\s/g,'');if(!/^\\+\\d{11,13}$/.test(p)){$('#p').setAttribute('aria-invalid','true');$('#err').textContent='Enter the phone number in international format, like +212 6…';return}if(!S.birth||!$('#n').value||!$('#e').value){$('#err').textContent='Fill in every field';return}Object.assign(S,{name:$('#n').value,email:$('#e').value,phone:p});await later(400);two()}};
const two=()=>{$('#app').innerHTML='<h2>Step 2 of 3: Plan</h2>'+['Solo','Team','Company'].map(x=>'<div class="row pick pl"><h3>'+x+'</h3><p>For '+({Solo:'one person',Team:'2 to 50 people',Company:'more than 50 people'})[x]+'</p></div>').join('')+'<div id=ex></div><button id=nx>Continue</button>';document.querySelectorAll('.pl').forEach(d=>d.onclick=()=>{S.plan=d.querySelector('h3').textContent;document.querySelectorAll('.pl').forEach(o=>{o.style.outline=o===d?'2px solid blue':'';o.setAttribute('aria-selected',o===d)});$('#ex').innerHTML=S.plan==='Solo'?'':'<label>Seats <input id=st type=number value=2></label> <label><input type=checkbox id=yr> Billed yearly</label>'});
 $('#nx').onclick=async()=>{if(!S.plan)return;S.seats=$('#st')?.value;S.yearly=!!$('#yr')?.checked;await later(400);three()}};
const three=()=>{$('#app').innerHTML='<h2>Step 3 of 3: Confirm</h2><p>'+esc(S.name)+', '+esc(S.plan)+'</p><div class=pick id=nl role=switch aria-checked=true>Send me the newsletter</div><button id=nx disabled>Create account</button><p><label><input type=checkbox id=tos> I accept the terms</label></p>';$('#nl').onclick=()=>{S.news=!S.news;$('#nl').setAttribute('aria-checked',S.news)};$('#tos').onchange=e=>{$('#nx').disabled=!e.target.checked};$('#nx').onclick=async()=>{$('#nx').textContent='Creating…';await later(700);S.done=true;$('#app').innerHTML='<h2>Welcome</h2><p>Member number <b>M-7730</b></p>'}};one()</script>`,
  },
  invoices: {
    goal: 'In the invoices table, find the customer with the highest UNPAID amount across all pages. Open that invoice and send a reminder with the note "Second notice". Report the customer and the amount.',
    check: `S.sent==='INV-118|Second notice'`, answer: () => /Atlas Print.*9[, ]?410|9[, ]?410.*Atlas Print/s,
    page: `<title>Invoices</title><div id=app></div><script>const N=['Orion Foods','Baker & Sons','Nile Travel','Kappa Tools','Delta Books','Sun Dental','Rif Coffee','Lumen AV'],R=Array.from({length:24},(_,i)=>({id:'INV-'+(101+i),c:N[i%8]+(i>7?' '+(1+(i>>3)):''),a:700+((i*7919)%6300),s:i%3?'Paid':'Unpaid'}));R[4].a=12950;R[4].s='Paid';R[17]={id:'INV-118',c:'Atlas Print',a:9410,s:'Unpaid'};R[9].a=8120;R[9].s='Unpaid';R[13].a=9890;R[13].s='Paid';let p=0;
const list=async()=>{await later(350);$('#app').innerHTML='<h2>Invoices</h2><table><tr><th>No<th>Customer<th>Amount<th>Status<th></tr>'+R.slice(p*8,p*8+8).map(r=>'<tr><td>'+r.id+'<td>'+esc(r.c)+'<td>$'+r.a.toLocaleString('en')+'<td>'+r.s+'<td><button class=o title=Open><svg width=12 height=12><circle cx=6 cy=6 r=5 /></svg></button></tr>').join('')+'</table><button id=pv '+(p?'':'disabled')+' aria-label="Previous page">‹</button> Page '+(p+1)+' of 3 <button id=nx '+(p<2?'':'disabled')+' aria-label="Next page">›</button>';$('#pv').onclick=()=>{p--;list()};$('#nx').onclick=()=>{p++;list()};document.querySelectorAll('.o').forEach((b,i)=>b.onclick=()=>one(R[p*8+i]))};
const one=async r=>{await later(350);$('#app').innerHTML='<button id=bk>Back to list</button><h2>'+r.id+' '+esc(r.c)+'</h2><p>Amount $'+r.a.toLocaleString('en')+', '+r.s+'</p>'+(r.s==='Paid'?'<p>Nothing to do</p>':'<button id=rm>Send reminder…</button>');$('#bk').onclick=list;if($('#rm'))$('#rm').onclick=()=>{const d=document.createElement('dialog');d.innerHTML='<h3>Reminder</h3><textarea aria-label=Note></textarea><br><button>Cancel</button><button>Send</button>';document.body.append(d);d.showModal();const b=d.querySelectorAll('button');b[0].onclick=()=>d.remove();b[1].onclick=async()=>{await later(400);S.sent=r.id+'|'+d.querySelector('textarea').value;d.remove();$('#rm').outerHTML='<p>Reminder sent</p>'}}};list()</script>`,
  },
  mail: {
    goal: 'Reply to the email from Yassine about the workshop: tell him the room and the start time, which are in another email in this inbox. Then archive the newsletter.',
    check: `/B214/.test(S.reply||'')&&/14[:h.]?30|2[:.]30/.test(S.reply||'')&&S.to==='Yassine Alami'&&S.archived==='Weekly deals'`,
    page: `<title>Inbox</title><h2>Inbox</h2><div id=l></div><div id=v></div><script>let M=[{f:'Shop news',s:'Weekly deals',b:'Our newsletter: 20% off everything.'},{f:'Yassine Alami',s:'Workshop on Thursday',b:'Hi, where is the workshop and when does it start? Thanks, Yassine'},{f:'Campus office',s:'Room booking confirmed',b:'Your booking for the workshop: Thursday, room B214, doors 14:00, start 14:30, end 17:00.'},{f:'Campus office',s:'Room booking cancelled',b:'Your booking of room A101 for the workshop (start 10:00) was cancelled.'},{f:'Lina',s:'Lunch?',b:'Pizza at 12?'}];
const list=()=>{$('#l').innerHTML=M.map(m=>'<div class="row pick"><b>'+m.f+'</b> <span>'+m.s+'</span> <button class=a><i class="icon-archive"></i></button></div>').join('');[...$('#l').children].forEach((d,i)=>{d.onclick=()=>open(M[i]);d.querySelector('.a').onclick=async e=>{e.stopPropagation();await later(250);S.archived=S.archived?S.archived+','+M[i].s:M[i].s;M.splice(i,1);list()}})};
const open=async m=>{$('#v').innerHTML='Loading…';await later(400);$('#v').innerHTML='<h3>'+m.s+'</h3><p>From '+m.f+'</p><p>'+m.b+'</p><button id=r>Reply</button>';$('#r').onclick=()=>{$('#v').insertAdjacentHTML('beforeend','<div contenteditable=true role=textbox aria-label="Message" style="border:1px solid;min-height:60px"></div><button id=s>Send</button>');$('#s').onclick=async()=>{const t=$('[contenteditable]').innerText;if(!t.trim())return;await later(400);S.reply=t;S.to=m.f;$('#v').innerHTML='<p>Sent</p>'}}};list()</script>`,
  },
  board: {
    goal: 'On the board: move "Fix login" to Done, move "Write docs" to Doing, and rename "Tst report" to "Test report".',
    check: `S.where('Fix login')==='Done'&&S.where('Write docs')==='Doing'&&S.where('Test report')==='To do'&&!S.where('Tst report')&&S.where('New logo')==='Doing'`,
    page: `<title>Board</title><h2>Board</h2><div id=b></div><script>const B={'To do':['Write docs','Tst report','Plan sprint'],Doing:['Fix login','New logo'],Done:['Set up CI']};let d;S.where=t=>Object.keys(B).find(k=>B[k].includes(t));
const draw=()=>{$('#b').innerHTML=Object.keys(B).map(k=>'<div class=col data-k="'+k+'"><h3>'+k+'</h3>'+B[k].map(c=>'<div class=card draggable=true>'+c+'</div>').join('')+'</div>').join('');document.querySelectorAll('.card').forEach(c=>{c.ondragstart=()=>{d=c.textContent};c.ondblclick=()=>{const o=c.textContent,k=c.parentNode.dataset.k;c.innerHTML='<input aria-label="Card title">';const i=c.firstChild;i.value=o;i.focus();i.onkeydown=e=>{if(e.key==='Enter'){B[k][B[k].indexOf(o)]=i.value;draw()}if(e.key==='Escape')draw()}}});document.querySelectorAll('.col').forEach(c=>{c.ondragover=e=>e.preventDefault();c.ondrop=async()=>{const t=d;for(const k in B)B[k]=B[k].filter(x=>x!==t);B[c.dataset.k].push(t);await later(150);draw()}})};draw()</script>`,
  },
  feed: {
    goal: 'Find the post by "Salma Idrissi" about hiking (she has more than one post) and like it. Report how many likes it has afterwards.',
    check: `S.liked==='61'`, answer: () => /\b129\b/,
    page: `<title>Feed</title><h2>Feed</h2><div id=f></div><p id=more>Loading more…</p><div id=ck style="position:fixed;inset:0;background:#000a"><div style="background:#fff;margin:80px auto;width:320px;padding:16px"><h3>We value your privacy</h3><p>We and our 812 partners store cookies.</p><button id=ok>Accept all</button> <button id=no>Reject all</button></div></div><script>let n=0,busy=0;const W=['Karim','Lea','Omar','Ines','Tom'];
const post=i=>{const s=i===22||i===61,h=i===61;return '<div class=row data-i='+i+'><b>'+(s?'Salma Idrissi':W[i%5]+' '+i)+'</b><p>'+(h?'Best hiking trail near Imlil: start before sunrise.':s?'New recipe: lemon cake.':i===40?'Hiking boots for sale, size 42':'Post number '+i+' about '+['music','films','football'][i%3])+'</p><button class=k aria-label=Like><i class="fa-heart"></i></button> <span>'+(h?128:i*3%50)+' likes</span></div>'};
const add=async()=>{if(busy||n>=90)return;busy=1;await later(n?450:50);$('#f').insertAdjacentHTML('beforeend',Array.from({length:15},(_,k)=>post(n+k)).join(''));n+=15;busy=0;if(n>=90)$('#more').textContent='That is all'};add();addEventListener('scroll',()=>{if(innerHeight+scrollY>document.body.scrollHeight-300)add()});
$('#f').onclick=e=>{const b=e.target.closest('.k');if(!b)return;const r=b.closest('.row'),s=r.querySelector('span');s.textContent=(parseInt(s.textContent)+1)+' likes';b.disabled=true;S.liked=(S.liked?S.liked+',':'')+r.dataset.i};$('#ok').onclick=$('#no').onclick=e=>{S.cookies=e.target.id;$('#ck').remove()}</script>`,
  },
  settings: {
    goal: 'In the settings: turn on two-factor authentication, turn off marketing emails, set the time zone to Casablanca, and delete the API key named "old-ci". Save everything.',
    check: `S.saved&&S.saved.tfa===true&&S.saved.marketing===false&&S.saved.product===true&&S.saved.tz==='Africa/Casablanca'&&S.deleted==='old-ci'`,
    page: `<title>Settings</title><h2>Settings</h2><div id=t role=tablist>${['General', 'Security', 'Notifications', 'API keys'].map(x => `<button role=tab>${x}</button>`).join('')}</div><div id=p></div><div style="position:fixed;bottom:0;left:0;right:0;background:#eef;padding:8px"><button id=sv disabled>Save changes</button> <span id=st></span></div><script>const V={tfa:false,marketing:true,product:true,tz:'Europe/Paris'},K=['prod','old-ci','ci'];const Z=['Africa/Cairo','Africa/Casablanca','Africa/Lagos','America/New_York','Asia/Tokyo','Europe/London','Europe/Madrid','Europe/Paris'];
const ch=()=>{$('#sv').disabled=false;$('#st').textContent='Unsaved changes'},sw=(k,l)=>'<div class=row>'+l+' <span class=pick role=switch data-k='+k+' aria-label="'+l+'" aria-checked='+V[k]+'>⏺</span></div>';
const P={General:()=>'<div class=row>Time zone <div role=combobox tabindex=0 id=tz class=pick aria-label="Time zone" aria-expanded=false>'+V.tz+'</div><div id=tl></div></div>',Security:()=>'<details><summary>Sign-in</summary>'+sw('tfa','Two-factor authentication')+'</details>',Notifications:()=>sw('product','Product updates')+sw('marketing','Marketing emails'),'API keys':()=>K.map(k=>'<div class=row>'+k+' <button class=del><i class="lucide-trash"></i></button></div>').join('')};
const show=async n=>{document.querySelectorAll('[role=tab]').forEach(b=>b.setAttribute('aria-selected',b.textContent===n));$('#p').innerHTML='…';await later(200);$('#p').innerHTML=P[n]();document.querySelectorAll('[role=switch]').forEach(s=>s.onclick=()=>{V[s.dataset.k]=!V[s.dataset.k];s.setAttribute('aria-checked',V[s.dataset.k]);ch()});document.querySelectorAll('.del').forEach((b,i)=>b.onclick=()=>{const d=document.createElement('dialog');d.innerHTML='<p>Delete key '+K[i]+'? Type its name to confirm.</p><input aria-label="Key name"><button>Cancel</button><button disabled>Delete</button>';document.body.append(d);d.showModal();const [c,x]=d.querySelectorAll('button'),f=d.querySelector('input');f.oninput=()=>{x.disabled=f.value!==K[i]};c.onclick=()=>d.remove();x.onclick=async()=>{await later(300);S.deleted=(S.deleted?S.deleted+',':'')+K[i];K.splice(i,1);d.remove();show(n)}});
 if($('#tz'))$('#tz').onclick=()=>{$('#tz').setAttribute('aria-expanded','true');$('#tl').innerHTML='<input placeholder="Filter"><div role=listbox></div>';const f=$('#tl input'),dr=()=>{$('#tl [role=listbox]').innerHTML=Z.filter(z=>z.toLowerCase().includes(f.value.toLowerCase())).map(z=>'<div role=option class=pick>'+z+'</div>').join('');document.querySelectorAll('[role=option]').forEach(o=>o.onclick=()=>{V.tz=o.textContent;ch();$('#tz').textContent=V.tz;$('#tl').innerHTML=''})};f.oninput=dr;dr();f.focus()}};
document.querySelectorAll('[role=tab]').forEach(b=>b.onclick=()=>show(b.textContent));$('#sv').onclick=async()=>{await later(400);S.saved={...V};$('#sv').disabled=true;$('#st').textContent='All changes saved'};show('General')</script>`,
  },
  flights: {
    goal: 'Book the cheapest NONSTOP flight that lands before 14:00, for 2 passengers. Report the flight number and the total price for both.',
    check: `S.booked==='AT 804|2'`, answer: () => /AT ?804[\s\S]*\$?\s?378|378[\s\S]*AT ?804/,
    page: `<title>Flights</title><h2>Casablanca to Paris, 12 May</h2><label>Passengers <select id=n><option>1<option>2<option>3</select></label> <label><input type=checkbox id=ns> Nonstop only</label> <label>Sort <select id=so><option>Departure<option>Price</select></label><div id=l></div><script>const F=[['AT 760','07:05','10:20',0,204],['VY 118','08:10','15:40',1,96],['AT 804','09:15','12:30',0,189],['TO 311','10:40','13:55',0,189.5],['AF 109','11:30','14:45',0,151],['U2 420','06:20','13:10',1,121],['AT 778','15:25','18:40',0,139]];
const dr=async()=>{$('#l').innerHTML='<p>Loading prices…</p>';await later(450);let f=F.filter(x=>!$('#ns').checked||!x[3]);if($('#so').value==='Price')f=[...f].sort((a,b)=>a[4]-b[4]);$('#l').innerHTML=f.map(x=>'<div class=row><b>'+x[0]+'</b> <span>'+x[1]+' → '+x[2]+'</span> <span>'+(x[3]?x[3]+' stop':'Nonstop')+'</span> <span>$'+x[4]+' per person</span> <button>Select</button></div>').join('');document.querySelectorAll('#l button').forEach((b,i)=>b.onclick=()=>pay(f[i]))};
const pay=async x=>{const n=+$('#n').value;await later(400);document.body.innerHTML='<h2>Review</h2><p>'+x[0]+', '+x[1]+' to '+x[2]+'</p><p>'+n+' passenger(s), total $'+x[4]*n+'</p><p>Extras: <label><input type=checkbox checked id=ins> Travel insurance (+$35)</label></p><button id=bk>Book now</button>';$('#bk').onclick=async()=>{await later(500);S.booked=x[0]+'|'+n+($('#ins').checked?'|insurance':'');document.body.innerHTML='<h2>Booked</h2><p>'+x[0]+' for '+n+'. Total paid $'+(x[4]*n+($('#ins')?.checked?35:0))+'</p>'}};
['n','ns','so'].forEach(i=>$('#'+i).onchange=dr);dr()</script>`,
  },
};
TASKS.flights.goal += ' No extras.';

const site = http.createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end(`<!doctype html>${HEAD}${TASKS[new URL(q.url, 'http://x').pathname.slice(1)]?.page || 'Nothing here'}`); });
const kids = [];
(async () => {
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + site.address().port;
  const app = spawn(process.execPath, [path.join(__dirname, 'bench-browser-use.js'), '--app', root, '--only', 'none', '--no-first', '--serve'], { stdio: ['ignore', 'pipe', 'inherit'] });
  kids.push(app);
  const info = await new Promise((res, rej) => { let b = ''; app.stdout.on('data', d => { b += d; const m = b.match(/^\{"home".*\}$/m); if (m) res(JSON.parse(m[0])); }); app.on('exit', () => rej(new Error('The app ended:\n' + b))); });
  const ctl = JSON.parse(fs.readFileSync(info.control, 'utf8'));
  const trace = argv.includes('--trace') ? (id, ...a) => console.log(`  [${id}]`, ...a) : () => {};
  const rpc = async (method, params = {}) => { const r = await fetch(ctl.url, { method: 'POST', headers: { Authorization: `Bearer ${ctl.token}` }, body: JSON.stringify({ method, params }) }).then(x => x.json()); if (r.error) throw new Error(r.error); return r.result; };
  const jobs = Number(opt('--jobs', 2)), runs = Number(opt('--runs', 1));
  const pane = i => ({ name: 'eval' + i, type: 'browser', url: base + '/blank' });
  const panes = (await rpc('launch', { name: 'eval', layout: jobs > 1 ? { split: 'row', children: Array.from({ length: jobs }, (_, i) => pane(i)) } : pane(0) })).launches.map(l => l.id);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-eval-'));
  const names = Object.keys(TASKS).filter(n => new RegExp(opt('--task', '')).test(n));
  const work = Array.from({ length: runs }, () => names).flat(), rows = [];

  const drivers = {
    async pilot(paneId, goal, url, id) {
      const { Pilot, ClaudeBrain } = require(path.join(root, 'electron/browser-pilot.js'));
      const brain = drivers[paneId] ||= new ClaudeBrain({ model, effort: opt('--effort', 'low'), cwd });
      const t0 = Date.now(); let firstAct = 0;
      if (argv.includes('--trace')) { const ask = brain.ask.bind(brain); brain.ask = (c, on) => { trace(id, `${Date.now() - t0}ms ASK`, typeof c === 'string' ? c : '(picture) ' + c.at(-1).text); let o = ''; return ask(c, d => { o += d; on(d); }).then(r => { trace(id, `${Date.now() - t0}ms SAID`, o); return r; }); }; }
      const p = new Pilot({ rpc, brain, paneId, onEvent: e => { if (e.type === 'step') firstAct ||= Date.now() - t0; } });
      const r = await p.run(goal, { url });
      const ctx = brain.used; brain.close(); delete drivers[paneId]; // every task from a cold start and an empty context
      return { report: r.report, ok: r.ok, turns: r.turns, firstAct, ctx, cost: brain.last?.cost };
    },
    async worker(paneId, goal, url, id) {
      process.env.TERMINALVIBE_PANE_ID = paneId; process.env.TERMINALVIBE_DATA_DIR = path.join(info.home, '.terminalvibe');
      const { browserChild } = require(path.join(root, 'electron/delegate-mcp.js'));
      const brief = eval(fs.readFileSync(path.join(root, 'electron/delegate-mcp.js'), 'utf8').match(/const BROWSER_BRIEF = (`[\s\S]*?`);/)[1]);
      const w = driver === 'chat' ? chatArgs(paneId) : browserChild('claude', { prompt: '', model, control: info.control }), t0 = Date.now();
      const c = spawn('claude', w.args, { cwd, env: { ...process.env, ...w.env, CLAUDECODE: '' }, stdio: ['pipe', 'pipe', 'inherit'] }); kids.push(c);
      c.stdin.end(`${driver === 'chat' ? '' : brief}Open ${url} . ${goal}`);
      const kill = setTimeout(() => c.kill(), 150000);
      let b = '', firstAct = 0; c.stdout.on('data', d => { b += d; if (!firstAct && /"name":"[^"]*(browser_act|delegate_task)/.test(b)) firstAct = Date.now() - t0; });
      await new Promise(r => c.on('close', r)); clearTimeout(kill);
      const ev = b.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } }), fin = ev.find(e => e.type === 'result');
      for (const e of ev) if (e.type === 'assistant') for (const x of e.message.content) trace(id, x.type === 'tool_use' ? `${x.name} ${JSON.stringify(x.input).slice(0, 600)}` : x.text);
      return { report: fin?.result || '', ok: !fin?.is_error, turns: ev.filter(e => e.type === 'assistant').flatMap(e => e.message.content).filter(x => x.type === 'tool_use').length, firstAct, ctx: ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'].reduce((a, k) => a + (fin?.usage?.[k] || 0), 0), cost: fin?.total_cost_usd };
    },
  };
  drivers.chat = drivers.worker;
  // As chat-sdk.js delegateMcp starts a chat. The server gets the test app's home, so it can't find (and act on) the app you are using.
  const chatArgs = paneId => {
    const server = path.join(root, 'electron/delegate-mcp.js'), claude = spawnSync('which', ['claude'], { encoding: 'utf8' }).stdout.trim();
    const env = { HOME: info.home, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), TERMINALVIBE_DELEGATE_HARNESS: 'claude', TERMINALVIBE_DELEGATE_LAUNCH: JSON.stringify({ claude: { file: claude, args: [] } }),
      TERMINALVIBE_DELEGATE_ACCESS: 'edits', TERMINALVIBE_DELEGATE_ACCESS_FILE: '', TERMINALVIBE_DELEGATE_CWD: cwd, TERMINALVIBE_DATA_DIR: path.join(info.home, '.terminalvibe'), TERMINALVIBE_CONTROL_FILE: info.control, TERMINALVIBE_PANE_ID: paneId };
    return { env: { MCP_TOOL_TIMEOUT: '3600000' }, args: ['-p', '--output-format', 'stream-json', '--verbose', '--model', model, '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence', '--allowedTools', 'mcp__terminalvibe',
      '--mcp-config', JSON.stringify({ mcpServers: { terminalvibe: { type: 'stdio', command: process.execPath, args: [server], env } } }), '--append-system-prompt', require(server).subagentRules('claude')] };
  };
  let next = 0;
  await Promise.all(panes.map(async paneId => {
    for (let k; (k = next++) < work.length;) {
      const name = work[k], T = TASKS[name], url = `${base}/${name}`;
      await rpc('navigate', { paneId, url: base + '/blank', wait: 'load' });
      const t0 = Date.now(), r = await drivers[driver](paneId, T.goal, url, name).catch(err => ({ report: 'ERROR ' + err.stack }));
      const ms = Date.now() - t0;
      const state = await rpc('evaluate', { paneId, expression: `!!(${T.check})` }).then(v => v.value).catch(() => false);
      const want = T.answer?.(), said = !want || (want instanceof RegExp ? want.test(r.report) : r.report.includes(want));
      const row = { task: name, right: state === true && said, seconds: +(ms / 1000).toFixed(1), first: +((r.firstAct || 0) / 1000).toFixed(1), turns: r.turns, tokens: r.ctx, cost: +(r.cost || 0).toFixed(4), report: r.report };
      if (!row.right) row.state = await rpc('evaluate', { paneId, expression: 'JSON.stringify(S)' }).then(v => v.value).catch(e => e.message);
      rows.push(row);
      console.log(`${row.right ? 'right' : 'WRONG'}  ${name.padEnd(9)} ${String(row.seconds).padStart(5)} s  first action ${row.first} s  ${row.turns} turns  ${row.tokens} tok  $${row.cost}  ${row.report.replace(/\s+/g, ' ').slice(0, 130)}${row.state ? `  state ${row.state}` : ''}`);
    }
  }));
  const avg = k => (rows.reduce((a, r) => a + (r[k] || 0), 0) / rows.length);
  console.log(`== ${driver} ${model}: right ${rows.filter(r => r.right).length}/${rows.length}, ${avg('seconds').toFixed(1)} s per task, first action after ${avg('first').toFixed(1)} s, ${avg('turns').toFixed(1)} turns, $${avg('cost').toFixed(4)}`);
  if (opt('--json')) fs.writeFileSync(opt('--json'), JSON.stringify(rows, null, 2));
  fs.rmSync(cwd, { recursive: true, force: true });
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => { site.close(); site.closeAllConnections(); for (const k of kids) k.kill('SIGTERM'); setTimeout(() => process.exit(), 1500); });
process.on('SIGTERM', () => { for (const k of kids) k.kill('SIGTERM'); process.exit(143); });
