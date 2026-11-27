import countries from './data/countries.json'
import eventCategories from './data/cameo_event_categories.json'
import actorTypes from './data/cameo_actor_types.json'
import gkgThemes from './data/gkg_themes.json'

export { countries }
export const ontology = { event_categories: eventCategories, actor_types: actorTypes, gkg_themes: gkgThemes, countries }

const map = (from, to) => new Map(countries.filter(c => c[from] && c[to]).map(c => [c[from].toUpperCase(), c[to]]))
export const ISO_TO_CAMEO = map('code', 'cameo')
export const ISO_TO_FIPS = map('code', 'fips')
export const CAMEO_TO_FIPS = map('cameo', 'fips')
export const CAMEO_TO_ISO = map('cameo', 'code')
export const FIPS_TO_ISO = map('fips', 'code')
export const countryName = code => countries.find(c => c.code.toUpperCase() === String(code).toUpperCase())?.name || code

// Resolves a country name or ISO code to FIPS, like desktop's fips_for_bucket.
export function fipsFor(value) {
  const raw = String(value || '').trim()
  if (ISO_TO_FIPS.has(raw.toUpperCase())) return ISO_TO_FIPS.get(raw.toUpperCase()).toUpperCase()
  const needle = raw.replaceAll('-', ' ').toLowerCase()
  const match = countries.find(c => c.fips && c.name.toLowerCase() === needle)
    || countries.find(c => c.fips && c.name.toLowerCase().startsWith(needle))
  return match?.fips.toUpperCase() || null
}

// ── Rule countries ───────────────────────────────────────────────────────────
// A project's countries are an "any of" gate each lane applies first. A rule then narrows with three rows of ISO
// codes, the same on every lane: countries_all, countries_any, countries_none. Rules saved before the rows existed
// (CAMEO codes on Events, names on GKG, extras with a mode on news) are converted when read, never rewritten.
const list = (logic, key) => Array.isArray(logic?.[key]) ? logic[key].map(v => String(v).trim()).filter(Boolean) : []
const upper = values => [...new Set(values.map(v => v.toUpperCase()))]
const NEW_KEYS = ['countries_all', 'countries_any', 'countries_none']
const converted = new WeakMap() // saved rule logic is never changed in place, so each is converted once

export function countryRows(lane, logic) {
  if (!logic || typeof logic !== 'object') return { all: [], any: [], any2: [], none: [] }
  if (!converted.has(logic)) converted.set(logic, readRows(lane, logic))
  return converted.get(logic)
}

function readRows(lane, logic) {
  const rows = { all: [], any: [], any2: [], none: [] }
  if (NEW_KEYS.some(key => Array.isArray(logic[key]))) {
    for (const key of Object.keys(rows)) rows[key] = upper(list(logic, `countries_${key}`))
    return rows
  }
  // An "any" list of one country is the same as "all". GKG had two lists; a second "any" list of several
  // countries has no row of its own, so it is kept as any2: honoured by the collectors, not offered for new rules.
  const add = (codes, mode) => rows[mode !== 'any' || codes.length < 2 ? 'all' : rows.any.length ? 'any2' : 'any'].push(...codes)
  if (lane === 'events') {
    const cameo = list(logic, 'required_actor_countries')
    add((cameo.length ? cameo : logic.require_us_actor === true ? ['USA'] : []).map(c => CAMEO_TO_ISO.get(c.toUpperCase()) || c))
  } else if (lane === 'doc' || lane === 'context') {
    for (const key of ['required_countries', 'also_countries']) {
      const names = list(logic, key), codes = names.map(name => FIPS_TO_ISO.get(fipsFor(name)))
      // An unknown country means the rule cannot match, as on desktop: left in "all", it is never found.
      if (codes.some(code => !code)) rows.all.push(...names)
      else add(codes, logic[`${key}_mode`])
    }
  } else add(list(logic, 'countries'), logic.countries_mode)
  for (const key of Object.keys(rows)) rows[key] = upper(rows[key])
  return rows
}

export const hasRows = rows => rows.all.length + rows.any.length + rows.any2.length + rows.none.length > 0
// `has(code)` says whether an item involves a country; each lane answers from its own fields.
export const rowsPass = (has, rows) => rows.all.every(has) && (!rows.any.length || rows.any.some(has))
  && (!rows.any2.length || rows.any2.some(has)) && !rows.none.some(has)

// Stable 64-bit id (two independent 32-bit FNV-1a lanes). Desktop uses a SHA-256 prefix;
// ids only need to be stable within this browser, so a synchronous hash is enough.
export function hash(parts) {
  const text = parts.join('|')
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193)
    b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 15)
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0')
}

// ── GKG theme search (port of routers/ontology.rs) ──────────────────────────
const PREFIXES = [/^WB_\d+_/, /^EPU_CATS_/, /^EPU_POLICY_CAT_/, /^EPU_/, /^TAX_FNCACT_/, /^TAX_ETHNICITY_/, /^TAX_WORLDLANGUAGES_/,
  /^TAX_/, /^CRISISLEX_C\d+_/, /^CRISISLEX_/, /^UNGP_/, /^USPEC_/, /^SOC_/, /^MEDIA_/, /^GENERAL_/, /^WB_/]
export function tagToLabel(tag) {
  let s = tag
  const prefix = PREFIXES.find(p => p.test(s))
  if (prefix) {
    s = s.replace(prefix, '')
    const crisis = tag.match(/^CRISISLEX_C(\d+)_/)
    if (crisis && String(prefix) === String(/^CRISISLEX_C\d+_/)) s = `${s.replace(/_+$/, '')} (C${crisis[1]})`
  }
  s = s.replace(/(\D)\d+$/, '$1').replace(/^_+|_+$/g, '').replaceAll('_', ' ')
  s = s.split(/\s+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ')
  return s || tag
}

let entries
async function themeEntries() {
  entries ||= fetch(new URL('gkg-themes.txt', document.baseURI)).then(r => r.text()).then(text => text.split('\n').filter(Boolean).map(line => {
    const [tag, freq] = line.split('\t')
    const label = tagToLabel(tag.trim())
    return { tag: tag.trim(), label, freq: Number(freq) || 0, tagLower: tag.trim().toLowerCase(), labelLower: label.toLowerCase(), bonus: Math.log10(Math.max(Number(freq) || 0, 1) + 2) }
  }))
  return entries
}

export async function searchThemes(q, limit = 25) {
  const query = q.trim().toLowerCase()
  if (!query) return []
  const scored = []
  for (const e of await themeEntries()) {
    const base = e.tagLower === query ? 10 : e.tagLower.startsWith(query) ? 5 : e.labelLower.startsWith(query) ? 4
      : e.tagLower.includes(`_${query}`) ? 3 : e.labelLower.includes(query) ? 2 : e.tagLower.includes(query) ? 1 : 0
    if (base) scored.push([base + e.bonus, e])
  }
  return scored.sort((a, b) => b[0] - a[0]).slice(0, Math.min(Math.max(limit, 1), 100)).map(([, e]) => ({ tag: e.tag, label: e.label, freq: e.freq }))
}
