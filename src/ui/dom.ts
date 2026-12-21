// Tiny DOM helpers and the icon set.

type Child = Node | string | number | null | undefined | false | Child[]
type Props = Record<string, any>

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue
      if (k === 'class') el.className = v
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v)
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v)
      else if (k === 'html') el.innerHTML = v
      else if (k in el && k !== 'list' && typeof v !== 'string') (el as any)[k] = v
      else el.setAttribute(k, v === true ? '' : String(v))
    }
  }
  append(el, children)
  return el
}

function append(el: Element, children: Child[]) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue
    if (Array.isArray(c)) append(el, c)
    else el.append(c instanceof Node ? c : String(c))
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg'
export function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs?: Record<string, any> | null, ...children: (Node | string | null | false | undefined)[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag)
  if (attrs) for (const [k, v] of Object.entries(attrs)) { if (v !== null && v !== undefined && v !== false) el.setAttribute(k, String(v)) }
  for (const c of children) if (c) el.append(c)
  return el
}

export const clear = (el: Element) => { while (el.firstChild) el.removeChild(el.firstChild) }

const ico = (d: string, extra = '') => `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${d}</svg>`
export const ICON = {
  play: ico('<path d="M6.5 4.2v11.6L16 10z" fill="currentColor" stroke="none"/>'),
  pause: ico('<path d="M6.5 4.5v11M13.5 4.5v11" stroke-width="2.6"/>'),
  step: ico('<path d="M4.5 4.5v11l8-5.5z" fill="currentColor" stroke="none"/><path d="M15 4.5v11" stroke-width="2.2"/>'),
  reset: ico('<path d="M4 10a6 6 0 1 0 2-4.5"/><path d="M3.5 3.5v3.2h3.2"/>'),
  share: ico('<circle cx="5" cy="10" r="2"/><circle cx="14.5" cy="5" r="2"/><circle cx="14.5" cy="15" r="2"/><path d="M6.8 9l5.9-3M6.8 11l5.9 3"/>'),
  download: ico('<path d="M10 3.5v9M6.5 9.5l3.5 3.5 3.5-3.5M4 16h12"/>'),
  upload: ico('<path d="M10 13V4M6.5 7.5L10 4l3.5 3.5M4 16h12"/>'),
  plus: ico('<path d="M10 4.5v11M4.5 10h11"/>'),
  close: ico('<path d="M5.5 5.5l9 9M14.5 5.5l-9 9"/>'),
  chevron: ico('<path d="M7.5 5l5 5-5 5"/>'),
  down: ico('<path d="M5 7.5l5 5 5-5"/>'),
  wave: ico('<path d="M2.5 13h3.5V7h4v6h4V7h3.5"/>'),
  sun: ico('<circle cx="10" cy="10" r="3.2"/><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4"/>'),
  moon: ico('<path d="M16 11.5A6.5 6.5 0 0 1 8.5 4a6.5 6.5 0 1 0 7.5 7.5z"/>'),
  lock: ico('<rect x="5" y="9" width="10" height="7" rx="1.5"/><path d="M7 9V6.8a3 3 0 0 1 6 0V9"/>'),
  warn: ico('<path d="M10 3.5l7 12.5H3z"/><path d="M10 8.5v3.5M10 14.2v.1"/>'),
  error: ico('<circle cx="10" cy="10" r="7"/><path d="M10 6.5v4.2M10 13.3v.1"/>'),
  check: ico('<path d="M4.5 10.5l3.5 3.5 7.5-8"/>'),
  input: ico('<path d="M3 10h9M9 6.5l3.5 3.5L9 13.5M15.5 4v12"/>'),
  output: ico('<path d="M8 10h9M14 6.5l3.5 3.5-3.5 3.5M4.5 4v12"/>'),
  copy: ico('<rect x="7" y="7" width="9" height="9" rx="1.5"/><path d="M4 13V5.5A1.5 1.5 0 0 1 5.5 4H13"/>'),
  book: ico('<path d="M4 4.5h5a2 2 0 0 1 2 2V16a2 2 0 0 0-2-1.5H4zM16 4.5h-5a2 2 0 0 0-2 2"/><path d="M16 4.5v10h-3"/>'),
  trash: ico('<path d="M4.5 6h11M8 6V4.5h4V6M6 6l.7 10h6.6L14 6"/>'),
  flag: ico('<path d="M5 17V3.5M5 4h9l-1.8 3L14 10H5"/>'),
  folder: ico('<path d="M3 15.5v-11h4.6l1.8 2H17v9z"/>'),
  save: ico('<path d="M4 4h9.5L16 6.5V16H4zM7 4v4h5V4M7 16v-4.5h6V16"/>'),
  search: ico('<circle cx="9" cy="9" r="5"/><path d="M12.8 12.8L16.5 16.5"/>'),
  pencil: ico('<path d="M4.5 15.5l.6-3L13 4.6l2.4 2.4-7.9 7.9z"/>'),
  files: ico('<path d="M7 3.5h5l3.5 3.5v7H7z"/><path d="M4.5 6.5v10H12"/>'),
  info: ico('<circle cx="10" cy="10" r="7"/><path d="M10 9.2v4.3M10 6.6v.1"/>'),
}
export const icon = (name: keyof typeof ICON, cls = '') => h('span', { class: 'ico ' + cls, html: ICON[name] })
