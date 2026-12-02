import os, re
D = os.path.dirname(os.path.abspath(__file__))
OUT = '/mnt/c/Users/MohamedAmineBahassou/AppData/Local/Temp/claude/c4a77915935e8e03/fda5c5ea-d643-46ea-88a2-70707a500f82/scratchpad/bgtasks.html'
STYLE = 'style="width:100%;height:auto;display:block;border-radius:var(--radius);border:1px solid var(--border);margin-top:8px"'
src = open(OUT).read()
if '<!doctype' in src: src = src.split('<body>', 1)[1].rsplit('</body>', 1)[0]
inline = lambda m: open(os.path.join(D, m.group(1).split('\\')[-1])).read().replace('<svg ', f'<svg {STYLE} ', 1)
open(OUT, 'w').write('<!doctype html><html><body>' + re.sub(r'<img src="([^"]+)">', inline, src) + '</body></html>')
print('ok')
