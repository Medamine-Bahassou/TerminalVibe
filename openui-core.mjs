// OpenUI's pure side for openui-view.jsx (and scripts/test-openui.js, without a DOM): the component library, fence
// detection and the sent answers.
import { createParser } from '@openuidev/lang-core';
import { openuiChatLibrary as library } from '@openuidev/react-ui/genui-lib';

export { library };
export const str = v => v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);

let parser;
const parse = src => { try { return (parser ||= createParser(library.toJSONSchema(), library.root)).parse(String(src)); } catch { return null; } };
// A fence holds UI when it parses to a root component.
export const isProgram = src => !!parse(src)?.root;
// Every ImageGallery's pictures ([{src, label}][], in order): the app's viewer pages through all of them (the gallery
// itself shows only its first few tiles).
export function galleries(src) {
  const out = [];
  const walk = v => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== 'object') return;
    if (v.type === 'element' && v.typeName === 'ImageGallery')
      out.push((v.props?.images || []).filter(i => i?.src).map(i => ({ src: i.src, label: i.alt || i.details || '' })));
    Object.values(v.type === 'element' ? v.props || {} : v).forEach(walk);
  };
  walk(parse(src)?.root);
  return out;
}
// A Card's sources ({title, url, sourceName}[]): the app lists them under the reply's Sources button.
export const sources = src => (parse(src)?.root?.props?.sources || []).filter(s => /^https?:\/\//i.test(s?.url || ''));

// A sent ```openui-action block, for people: [label, value] rows (the answers, else the values, else the context).
export function answer(src) {
  let a;
  try { a = JSON.parse(src); } catch { return null; }
  if (!a || typeof a !== 'object') return null;
  const rows = Array.isArray(a.answers) && a.answers.length ? a.answers.filter(Array.isArray).map(([k, v]) => [str(k), str(v)])
    : Object.entries(a.values && typeof a.values === 'object' ? a.values : {}).map(([k, v]) => [k, Array.isArray(v) ? v.map(str).join(', ') : str(v)]);
  if (!rows.length && a.context && typeof a.context === 'object') for (const [k, v] of Object.entries(a.context)) rows.push([k, str(v)]);
  return rows.filter(([, v]) => v);
}
