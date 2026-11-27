import { describe, expect, it } from 'vitest'
import { compileQueries, mentions, rssItems, rssUrl, rssWindows, simpleFilterPasses } from './rss.js'

const feed = items => `<?xml version="1.0"?><rss version="2.0"><channel>${items.map(i => `<item><title>${i.title}</title><link>${i.link}</link><guid>${i.link}</guid><pubDate>${i.date || 'Sun, 27 Sep 2026 10:00:00 GMT'}</pubDate><description>${i.description || ''}</description><source url="https://www.reuters.com">Reuters</source></item>`).join('')}</channel></rss>`
const project = { project_id: 'p', countries_focus: ['MX'] }
const window = ['2026-09-27T00:00:00.000Z', '2026-09-28T00:00:00.000Z']

describe('Google News RSS', () => {
  it('supports required-term matches in text or existing entity metadata', () => {
    const logic = { query_terms: ['flood'], require_any: ['Italy'] }
    expect(simpleFilterPasses(logic, 'Flood in Italy')).toBe(true)
    expect(simpleFilterPasses(logic, 'Flood in Canada')).toBe(false)
    expect(simpleFilterPasses(logic, 'Flood', '', { locations: ['Northern Italy'] })).toBe(true)
    expect(simpleFilterPasses({ action_core: ['flood'], require_any: ['Italy'] }, 'Flood in Canada')).toBe(true)
  })
  it('defers simple-mode filtering until after NLP when collecting candidates', () => {
    const xml = feed([{ title: 'Flood warnings issued', link: 'https://news.example/a' }])
    const rule = { bucket_name: 'Floods', lane: 'rss', enabled: true, logic: { query_terms: ['flood'], require_any: ['Italy'] } }
    expect(rssItems(xml, project, rule, { label: 'US:en', query: 'flood' }, ...window)).toHaveLength(0)
    const candidates = rssItems(xml, project, rule, { label: 'US:en', query: 'flood' }, ...window, { deferSimpleFilter: true })
    expect(candidates).toHaveLength(1)
    expect(simpleFilterPasses(rule.logic, candidates[0].title_or_summary, '', { locations: ['Northern Italy'] })).toBe(true)
  })
  const advanced = { bucket_name: 'Deportations', lane: 'rss', enabled: true, logic: { action_core: ['deport'], action_alt: ['removal', 'expel', 'expulsion'], exclude: ['football'] } }

  it('builds strict, balanced and recall searches without desktop one-day limits', () => {
    const queries = compileQueries(project, advanced)
    expect(queries.map(q => q.label)).toEqual(['Strict', 'Balanced', 'Recall'])
    expect(queries[0].query).toBe('Mexico deport -football')
    expect(compileQueries(project, { ...advanced, logic: { query_plan: ['asylum when:1d'] } })[0].query).toBe('asylum')
    expect(rssUrl('asylum', 'MX:es', ...window)).toContain('after%3A2026-09-27%20before%3A2026-09-28')
  })
  it('keeps matching stories with their reasons and drops excluded or off-topic ones', () => {
    const xml = feed([
      { title: 'Mexican officials deport 40 people - Reuters', link: 'https://news.example/a', description: '&lt;a href="x"&gt;Mexico removal flights resume&lt;/a&gt;' },
      { title: 'Mexico deport football star', link: 'https://news.example/b' },
      { title: 'Deport debate in Canada', link: 'https://news.example/c' },
      { title: 'Mexico deport story from last week', link: 'https://news.example/d', date: 'Sun, 20 Sep 2026 10:00:00 GMT' },
    ])
    const items = rssItems(xml, project, advanced, { label: 'Strict', query: 'Mexico deport' }, ...window)
    expect(items.map(i => i.url)).toEqual(['https://news.example/a'])
    expect(items[0].normalized).toMatchObject({ matched_action_core: ['deport'], matched_action_alt: ['removal'], matched_countries: ['Mexico'], score: 7, source_name: 'Reuters' })
    expect(items[0].snippet_or_context).toBe('Mexico removal flights resume')
  })
  it('applies require_any to simple searches', () => {
    const simple = { bucket_name: 'Border', lane: 'rss', enabled: true, logic: { query_terms: ['Niger'], require_any: ['border'] } }
    const xml = feed([{ title: 'Niger reopens border', link: 'https://news.example/a' }, { title: 'Niger football', link: 'https://news.example/b' }])
    expect(rssItems(xml, project, simple, { label: 'US:en', query: 'Niger' }, ...window).map(i => i.url)).toEqual(['https://news.example/a'])
  })
  it('drops loose Google News matches that never mention a search term', () => {
    const simple = { bucket_name: 'Asylum', lane: 'rss', enabled: true, logic: { query_terms: ['asylum', 'sequía'] } }
    const xml = feed([
      { title: 'Asylum-seekers wait at border', link: 'https://news.example/a' },
      { title: 'Sequias históricas en Sonora', link: 'https://news.example/b' },
      { title: 'Kamelot en Barcelona: horarios de los conciertos', link: 'https://news.example/c' },
    ])
    expect(rssItems(xml, project, simple, { label: 'US:en', query: 'asylum' }, ...window, { deferSimpleFilter: true }).map(i => i.url)).toEqual(['https://news.example/a', 'https://news.example/b'])
  })
  it('matches terms at word starts and ignores the outlet name', () => {
    expect(mentions('Public transport strike', 'sport')).toBe(false)
    expect(mentions('Deported families return', 'deport')).toBe(true)
    expect(simpleFilterPasses({ query_terms: ['x'], require_any: ['Russia'] }, 'Trade talks', '', { locations: ['US'] })).toBe(false)
    const rule = { bucket_name: 'D', lane: 'rss', enabled: true, logic: { action_core: ['deport'] } }
    const xml = feed([{ title: 'Canada to deport 40 people - Mexico News Daily', link: 'https://news.example/a' }]).replace('>Reuters<', '>Mexico News Daily<')
    expect(rssItems(xml, project, rule, { label: 'Strict', query: 'deport' }, ...window)).toHaveLength(0)
    expect(rssItems(xml.replace('Canada to', 'Mexico to'), project, rule, { label: 'Strict', query: 'deport' }, ...window)).toHaveLength(1)
  })
  it('covers a long absence with week-long windows', () => {
    expect(rssWindows('2026-09-01T12:00:00.000Z', '2026-09-20T00:00:00.000Z').map(w => w.start.slice(0, 10))).toEqual(['2026-09-01', '2026-09-08', '2026-09-15'])
  })
})

describe('rule countries: all of / any of / none of', () => {
  const three = { project_id: 'p', countries_focus: ['US', 'GA', 'MX'] }
  const rule = logic => ({ bucket_name: 'Pairs', lane: 'rss', enabled: true, logic: { action_core: ['deport'], ...logic } })
  const kept = (project, logic, title) => rssItems(feed([{ title, link: 'https://news.example/a' }]), project, rule(logic), { label: 'Strict', query: '' }, ...window)

  it('requires a pair of project countries, which the project gate alone cannot', () => {
    const pair = { countries_all: ['US', 'GA'], countries_any: [], countries_none: [] }
    expect(compileQueries(three, rule(pair))[0].query).toBe('"United States" Gabon deport')
    expect(kept(three, pair, 'United States to deport migrants to Gabon')).toHaveLength(1)
    expect(kept(three, pair, 'Mexico to deport migrants')).toHaveLength(0)
    expect(kept(three, pair, 'U.S. to deport Gabonese nationals')[0].countries_focus).toEqual(['US', 'GA'])
  })
  it('applies any-of and none-of rows in the search and the filter', () => {
    const logic = { countries_all: ['US'], countries_any: ['GA', 'MX'], countries_none: ['FR'] }
    expect(compileQueries(three, rule(logic))[0].query).toBe('"United States" (Gabon OR Mexico) deport -France')
    expect(kept(three, logic, 'United States to deport Mexicans')).toHaveLength(1)
    expect(kept(three, logic, 'United States to deport 40 people')).toHaveLength(0)
    expect(kept(three, logic, 'United States and France deport Mexicans')).toHaveLength(0)
  })
  it('reads rules saved before the rows existed', () => {
    const us = { project_id: 'p', countries_focus: ['US'] }
    expect(compileQueries(us, rule({ countries: ['GA', 'MX'], countries_mode: 'any' }))[0].query).toBe('"United States" (Gabon OR Mexico) deport')
    expect(compileQueries(us, rule({ countries: ['GA', 'MX'] }))[0].query).toBe('"United States" Gabon Mexico deport')
  })
  it('compiles guided rules on every run, so a saved plan cannot outlive a change of project countries', () => {
    const saved = rule({ query_plan: ['"United States" deport when:1d'] })
    expect(compileQueries({ project_id: 'p', countries_focus: ['GA'] }, saved)[0].query).toBe('Gabon deport')
  })
  it('does not read the word "us" as the United States', () => {
    const us = { project_id: 'p', countries_focus: ['US'] }
    expect(kept(us, {}, 'Rwanda tells us it will deport migrants')).toHaveLength(0)
    expect(kept(us, {}, 'US to deport migrants')).toHaveLength(1)
    expect(kept(us, {}, 'México and the U.S. deport migrants')[0].normalized.matched_countries).toEqual(['United States'])
  })
})
