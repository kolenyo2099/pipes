// End-to-end smoke test: real built extension in Chromium + real bridge/Code.gs behind a local HTTP server.
//   cd extension && npm run build && cd ../smoke && npm install && node run.mjs
import { chromium } from 'playwright'
import { spawn, spawnSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'
import os from 'node:os'

const here = path.dirname(fileURLToPath(import.meta.url))
const built = path.join(here, '..', 'extension', 'dist')
// Headless Chromium cannot click Chrome's permission prompt, so load a copy with all-sites access already granted.
const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-dist-'))
fs.cpSync(built, dist, { recursive: true })
const manifest = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8'))
manifest.host_permissions.push('<all_urls>')
fs.writeFileSync(path.join(dist, 'manifest.json'), JSON.stringify(manifest))
const shots = process.env.SMOKE_SHOTS  // optional folder for screenshots of each view
const PORT = 8787, BRIDGE = `http://127.0.0.1:${PORT}/`
const PORT2 = 8788, BRIDGE2 = `http://127.0.0.1:${PORT2}/`  // a second team project: its own sheet
const results = []
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`) }

// A tiny webm for the media check (skipped when ffmpeg is missing).
const video = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-video-')), 't.webm')
const haveVideo = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=160x120:rate=10', '-c:v', 'libvpx', '-b:v', '100k', video]).status === 0
const image = path.join(path.dirname(video), 't.png')
const haveImage = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=400x300', '-frames:v', '1', image]).status === 0
const server = spawn('node', [path.join(here, 'fake-bridge.js'), String(PORT)], { stdio: 'inherit', env: { ...process.env, ...(haveVideo && { SMOKE_VIDEO: video }), ...(haveImage && { SMOKE_IMAGE: image }) } })
const server2 = spawn('node', [path.join(here, 'fake-bridge.js'), String(PORT2)], { stdio: 'inherit' })
process.on('exit', () => { server.kill(); server2.kill() })
await sleep(500)
const sheet = async () => (await fetch(BRIDGE + '_sheet')).json()
const archiveOf = async base => { const rows = (await (await fetch(base + '_sheet')).json()).Archive || []; return rows.slice(1).map(r => Object.fromEntries(rows[0].map((h, i) => [h, r[i]]))) }
const archive = () => archiveOf(BRIDGE)
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(250) } return null }

const context = await chromium.launchPersistentContext('', {
  channel: 'chromium', headless: true,
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
})
const errors = []
try {
  const sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
  const id = sw.url().split('/')[2]
  check('service worker starts', !!id, sw.url())
  check('outbox and capture loaded', await sw.evaluate(() => typeof pipelineEnqueue === 'function'))
  const status = () => sw.evaluate(() => new Promise(r => chrome.runtime.sendMessage({ type: 'pipeline:status' }, r)).catch(() => null))
  const swStatus = () => sw.evaluate(async () => {
    const s = await chrome.storage.local.get(['pipelineOutbox', 'pipelineLastError'])
    const q = s.pipelineOutbox || []
    return { pending: q.filter(i => !i.parked).length, parked: q.filter(i => i.parked).length, lastError: s.pipelineLastError || '' }
  })
  // Replaces the joined projects with one active project (what joining does in the UI).
  const setTeam = token => sw.evaluate(t => { const team = { id: 'proj-a', label: 'Project A', url: t.url, token: t.token, name: 'Smoke Tester' }; return chrome.storage.local.set({ pipelineTeams: [team], pipelineTeam: team }) }, { url: BRIDGE, token })

  // Not configured: saves are refused with a clear message.
  const refused = await sw.evaluate(() => pipelineEnqueue({ kind: 'capture', capture: { url: 'https://e.test/x' } }))
  check('save refused without a team', refused.ok === false, refused.error)

  // App page renders without errors.
  const app = await context.newPage()
  app.on('pageerror', e => errors.push('app: ' + e.message))
  if (process.env.SMOKE_VERBOSE) app.on('console', m => console.log('  app>', m.text().slice(0, 300)))
  await app.goto(`chrome-extension://${id}/index.html`)
  await app.waitForTimeout(1500)
  check('app page renders', (await app.locator('body').innerText()).length > 20)
  // A fresh install (no Canary project yet) must still be able to join a team.
  const skip = app.getByText('Skip tour')
  if (await skip.count()) await skip.click()  // first-run tour covers the page
  await app.getByRole('button', { name: 'Join or manage projects' }).click()
  const teamCard = await until(async () => (await app.getByRole('heading', { name: 'Team projects' }).count()) > 0, 4000)
  check('Team card reachable on a fresh install', !!teamCard, teamCard ? '' : (await app.locator('body').innerText()).slice(0, 200).replace(/\s+/g, ' '))
  if (teamCard) {
    await app.getByLabel('Join code').fill(Buffer.from(JSON.stringify({ url: 'https://script.google.com/macros/s/x/exec', token: 't' })).toString('base64url'))
    await app.getByLabel('Project name').fill('Smoke project')
    await app.getByLabel('Your name').fill('UI Tester')
    await app.getByRole('button', { name: 'Join', exact: true }).click()
    const saved = await until(() => sw.evaluate(async () => { const s = await chrome.storage.local.get(['pipelineTeam', 'pipelineTeams']); return s.pipelineTeam?.name === 'UI Tester' && s.pipelineTeam.label === 'Smoke project' && s.pipelineTeams.length === 1 && s.pipelineTeams[0].id === s.pipelineTeam.id }))
    check('  join code saves from the Team projects card', !!saved)
    check('  the sidebar shows the joined project and its views', !!(await until(async () => (await app.getByLabel('Team project').count()) > 0 && (await app.getByRole('button', { name: /Library/ }).count()) > 0, 4000)))
  }

  // Google results page: per-row save and "Save all" through the content script.
  await setTeam('smoke-token')
  const google = await context.newPage()
  google.on('pageerror', e => errors.push('google: ' + e.message))
  await google.route('https://www.google.com/search**', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body><div id="search">
    ${[1, 2, 3].map(n => `<div class="g"><a href="https://news.test/story-${n}"><h3>Story ${n}</h3></a><div class="VwiC3b">Snippet ${n}</div></div>`).join('')}
  </div></body></html>` }))
  await google.goto('https://www.google.com/search?q=smoke+test')
  const rowButton = await until(async () => (await google.locator('div.g button, div.g [role=button]').count()) > 0, 8000)
  check('content script adds save buttons on Google', !!rowButton)
  if (rowButton) {
    await google.locator('div.g button, div.g [role=button]').first().click()
    const first = await until(async () => (await archive()).length === 1 && (await archive())[0])
    check('per-row save reaches the sheet', !!first, first && `${first.ID} ${first.URL}`)
    if (first) {
      check('  saved by / query / source type', first['Saved By'] === 'Smoke Tester' && first.Query === 'smoke test' && first['Source Type'] === 'google',
        `${first['Saved By']} | ${first.Query} | ${first['Source Type']}`)
      check('  server-assigned id', /^ITEM-\d{4}-\d{5}$/.test(first.ID), first.ID)
    }
    const saveAll = google.getByText(/save all/i).first()
    if (await saveAll.count()) {
      await saveAll.click()
      const all = await until(async () => (await archive()).length === 3)
      check('"Save all" adds the other two, no duplicate', !!all, `${(await archive()).length} rows`)
    } else check('"Save all" control present', false)
  }

  // Canary save path (plain-text bridge reply).
  const canary = await sw.evaluate(() => pipelineEnqueue({ kind: 'canary', ref: 'canary-1',
    headers: ['canary_item_id', 'url', 'title_or_summary', 'source_type', 'goldstein_scale'],
    values: ['canary-1', 'https://gdelt.test/event', 'An event', 'events', -5] }))
  const canaryRow = await until(async () => (await archive()).find(r => r['Canary Item ID'] === 'canary-1'))
  check('canary save reaches the sheet', canary.ok && !!canaryRow, canaryRow && `${canaryRow['Source Type']} extra=${canaryRow.Extra}`)
  const canaryResult = await until(() => sw.evaluate(async () => (await chrome.storage.local.get('pipelineResults')).pipelineResults?.['canary-1']))
  check('  canary result recorded for the app', canaryResult?.ok === true)

  // Bridge down: retries with backoff, then parks; Retry delivers once it is back.
  await fetch(BRIDGE + '_fail', { method: 'POST', body: '{"on":true}' })
  await sw.evaluate(() => pipelineEnqueue({ kind: 'capture', capture: { url: 'https://down.test/1', title: 'While down', sourceType: 'page' } }))
  const parked = await until(async () => (await swStatus()).parked === 1, 30000)
  check('bridge down: parks after retries', !!parked, JSON.stringify(await swStatus()))
  check('  badge shows a count', (await sw.evaluate(() => chrome.action.getBadgeText({}))) === '1')
  await fetch(BRIDGE + '_fail', { method: 'POST', body: '{"on":false}' })
  await sw.evaluate(() => new Promise(r => chrome.runtime.sendMessage({ type: 'pipeline:retry' }, r)).catch(() => null))
  await sw.evaluate(() => retry())
  const recovered = await until(async () => (await archive()).some(r => r.URL === 'https://down.test/1'))
  check('retry delivers after the bridge recovers', !!recovered)
  check('  badge clears', !!(await until(async () => (await sw.evaluate(() => chrome.action.getBadgeText({}))) === '')))

  // The product views, against the same sheet: Library, Archive (real capture of a local page), Explore.
  const shot = async name => { if (shots) await app.screenshot({ path: path.join(shots, name + '.png') }) }
  const article = BRIDGE + '_article'
  // The pages captured here are served from 127.0.0.1, which the Archive refuses unless local addresses are allowed.
  await sw.evaluate(() => chrome.storage.local.set({ pipelineArchiveOptions: { fallback: true, wayback: false, fallbackWayback: false, localAddresses: true } }))
  await sw.evaluate(u => pipelineEnqueue({ kind: 'capture', capture: { url: u, title: 'Smoke article', sourceType: 'page', text: 'Page text sent at save time.' } }), article)
  const saved = await until(async () => (await archive()).find(r => r.URL === article))
  check('page save with text reaches the sheet', !!saved && ((await sheet()).Texts || []).some(r => r[0] === saved.ID && /save time/.test(r[1])), saved && saved.ID)
  await fetch(BRIDGE, { method: 'POST', body: JSON.stringify({ token: 'smoke-token', action: 'putTab', tab: 'pipeline_status', reset: true,
    rows: [['key', 'value'], ['explorer_url', article], ['finished_at', new Date().toISOString()], ['articles_total', '42'], ['ok', 'True']] }) })
  await app.reload()
  await app.waitForTimeout(1500)
  if (await app.getByText('Skip tour').count()) await app.getByText('Skip tour').click()
  await app.getByRole('button', { name: /Library/ }).first().click()
  check('Library lists the team\'s saves', !!(await until(async () => (await app.getByText('Smoke article').count()) > 0 && (await app.getByText('Story 1').count()) > 0, 8000)))
  await shot('library')
  await app.getByRole('button', { name: /^.{0,3}Archive$/ }).first().click()
  const card = app.locator('.card', { hasText: 'Smoke article' })
  check('Archive view lists pending items', !!(await until(async () => (await card.count()) > 0, 8000)))
  await shot('archive')
  if (await card.count()) {
    await card.getByRole('button', { name: 'Archive' }).click()
    // Headless Chromium stops running a page that is not in front (the Google test page was opened after the app).
    const done = await until(async () => { await app.bringToFront(); const r = (await archive()).find(r => r.URL === article); return r && r.Status !== 'pending' && r }, 90000)
    check('evidence capture completes', !!done && !!done['Evidence Hash'], done ? `${done.Status} by ${done['Captured By']} · ${done['Result Metadata']}`.slice(0, 300) : 'timed out')
    if (done) {
      const files = JSON.parse(done['Evidence Files'] || '[]').map(f => f.name)
      check('  screenshot, PDF, MHTML, HAR, DOM, hashes, manifest', ['screenshot.png', 'page.pdf', 'snapshot.mhtml', 'network.har', 'dom.html', 'hashes.txt', 'manifest.json'].every(n => files.includes(n)), files.join(', '))
      check('  publication date read from the page', files.includes('source-dates.json') && String(done['Published At']).startsWith('2026-03-04'), String(done['Published At']))
      check('  row unlocked and stamped', !done['Locked By'] && !!done['Captured At'] && !!done['Archived At'])
    }
    await shot('archive-done')
  }

  // Capture-engine checks: hidden content, scroll containers, media, manual capture (local pages from fake-bridge.js).
  const rowFor = async u => (await archive()).find(r => r.URL === u)
  const captureLocal = async (route, title) => {
    const u = BRIDGE + route
    await app.bringToFront()
    // Through the app page, like a content script would: Chrome may have put the idle service worker to sleep.
    await app.evaluate(u => chrome.runtime.sendMessage({ type: 'pipeline:save', item: { kind: 'capture', capture: { url: u, title: u.split('/').pop(), sourceType: 'page' } } }), u)
    await until(() => rowFor(u))
    await app.getByRole('button', { name: 'Refresh' }).click()
    const c = app.locator('.card', { hasText: u.split('/').pop() })
    if (!(await until(async () => (await c.count()) > 0, 8000))) return null
    await c.getByRole('button', { name: 'Archive', exact: true }).click()
    const row = await until(async () => { const r = await rowFor(u); return r && r.Status !== 'pending' && r }, 150000)
    if (!row && process.env.SMOKE_VERBOSE) console.log('  state>', await app.evaluate(() => document.visibilityState), JSON.stringify(await sw.evaluate(() => chrome.debugger.getTargets().then(t => t.filter(x => x.attached).map(x => x.url)))))
    return row
  }
  // Playwright renames downloads to opaque GUIDs, so find a downloaded file by the SHA-256 the sheet recorded for it.
  const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  const downloaded = async (row, name) => {
    const want = JSON.parse(row['Evidence Files'] || '[]').find(f => f.name === name)?.sha256
    const files = await sw.evaluate(() => chrome.downloads.search({}).then(d => d.filter(x => x.exists).map(x => x.filename)))
    return want && files.find(f => sha(f) === want)
  }
  const issues = r => (JSON.parse(r['Result Metadata'] || '{}').capture_issues || []).map(i => i.code)

  const stuck = await captureLocal('_hidden-stuck')
  check('(a) text stuck behind an animation → needs_review with hidden_content', !!stuck && stuck.Status === 'needs_review' && issues(stuck).includes('hidden_content'), stuck && `${stuck.Status} ${issues(stuck)}`)
  const reveal = await captureLocal('_hidden-reveal')
  check('(a) text revealed after a delay → done, no issues', !!reveal && reveal.Status === 'done' && !issues(reveal).length, reveal && `${reveal.Status} ${issues(reveal)}`)

  const shell = await captureLocal('_appshell')
  const shellPng = shell && await downloaded(shell, 'screenshot.png')
  if (shellPng) {
    const png = fs.readFileSync(shellPng), height = png.readUInt32BE(20)
    check('(b) app shell: screenshot covers the inner scroll panel (> 2500px; 900px without the fix)', height > 2500, `${png.readUInt32BE(16)}x${height}`)
  } else check('(b) app shell: screenshot covers the inner scroll panel', false, shell ? 'screenshot not found in downloads' : 'capture timed out')

  if (!haveVideo) console.log('SKIP (c) page with a <video>: ffmpeg not available')
  else {
    const vid = await captureLocal('_video')
    const names = vid ? JSON.parse(vid['Evidence Files'] || '[]') : []
    const clip = names.find(f => /\.webm$/.test(f.name))
    const file = clip && await downloaded(vid, clip.name)
    const hash = file && sha(file)
    check('(c) <video> saved into Evidence Files with its hash', !!clip && hash === clip.sha256 && vid.Status === 'done', vid && `${vid.Status} ${names.map(f => f.name).join(', ')}`)
    const meta = vid ? JSON.parse(vid['Result Metadata'] || '{}') : {}
    check('  its image and caption file are saved too, and the manifest data names how the video was obtained', names.some(f => /^media_image_1\.png$/.test(f.name)) && names.some(f => /^subtitles-1\.vtt$/.test(f.name)) && (meta.media || []).some(m => m.method === 'direct' && m.duration > 0 && m.width === 160), JSON.stringify(meta.media))
  }

  if (haveVideo) {
    const story = await captureLocal('_embed')
    const names = story ? JSON.parse(story['Evidence Files'] || '[]') : []
    const meta = story ? JSON.parse(story['Result Metadata'] || '{}') : {}
    check('(c) video in another site\'s embedded player is saved', names.some(f => /\.webm$/.test(f.name)) && story.Status === 'done', story && `${story.Status} ${names.map(f => f.name).join(', ')} ${JSON.stringify(meta.capture_issues)}`)
  }

  // (d) Manual capture of an already-open tab through the Archive view's own buttons.
  const wall = BRIDGE + '_walled'
  await sw.evaluate(u => pipelineEnqueue({ kind: 'capture', capture: { url: u, title: 'walled-item', sourceType: 'page' } }), wall)
  await until(() => rowFor(wall))
  await app.getByRole('button', { name: 'Refresh' }).click()
  const wcard = app.locator('.card', { hasText: 'walled-item' })
  await until(async () => (await wcard.count()) > 0, 8000)
  const opened = context.waitForEvent('page', { timeout: 10000 }).catch(() => null)
  await wcard.getByRole('button', { name: 'Capture from my tab' }).click()
  const userTab = await opened
  check('(d) "Capture from my tab" opens the URL in a normal tab', !!userTab && userTab.url().includes('_walled'))
  if (userTab) {
    await userTab.waitForLoadState('domcontentloaded')
    // The person solves the check: the page changes in place (no reload), which a reload-based capture would lose.
    await userTab.evaluate(() => { window.__marker = 42; document.title = 'Walled article'; document.body.innerHTML = '<main><h1>Walled article</h1>' + '<p>Text behind the wall that only the person could reach.</p>'.repeat(30) + '</main>' })
    await app.bringToFront()
    const tabCard = app.locator('.card', { hasText: 'Capture that tab now' })
    await until(async () => (await tabCard.count()) > 0, 8000)
    await tabCard.getByRole('button', { name: 'Capture that tab now' }).click()
    const manual = await until(async () => { const r = await rowFor(wall); return r && r.Status !== 'pending' && r }, 120000)
    const meta = manual ? JSON.parse(manual['Result Metadata'] || '{}') : {}
    check('(d) manual capture of the open tab → done, capture_mode manual, row unlocked', !!manual && manual.Status === 'done' && meta.capture_mode === 'manual' && !manual['Locked By'] && !!manual['Evidence Hash'], manual && `${manual.Status} ${manual['Result Metadata']}`.slice(0, 200))
    const text = manual && ((await sheet()).Texts || []).some(r => r[0] === manual.ID && /behind the wall/.test(r[1]))
    check('  the tab was not reloaded, is scriptable again, and its text reached the sheet', (await userTab.evaluate(() => window.__marker)) === 42 && !!text)
  }
  await app.getByRole('button', { name: /Explore/ }).first().click()
  check('Explore refuses an explorer address that is not on github.io', !!(await until(async () => (await app.getByText(/does not trust/).count()) > 0, 8000)) && (await app.locator('main iframe').count()) === 0, (await app.locator('main').innerText()).slice(0, 120).replace(/\s+/g, ' '))
  await shot('explore')
  await app.getByRole('button', { name: /Team searches/ }).first().click()
  await app.waitForTimeout(800)
  await shot('team-searches')

  // Query Forge: a saved query stays in its local ledger and is appended to the sheet's Queries tab.
  await app.getByRole('button', { name: /Queries/ }).first().click()
  const forge = app.frameLocator('iframe[title="Query Forge"]')
  await forge.getByRole('button', { name: /Advanced mode/ }).click()
  await forge.getByRole('button', { name: /skip tour/ }).click().catch(() => {})
  await forge.locator('#termsAnd').fill('smoke, forge')
  await until(async () => (await forge.locator('#pipelineProject').innerText()).includes('Project:'), 4000)
  await forge.locator('#btnSaveLedger').click()
  const queries = await until(async () => { const rows = (await sheet()).Queries; return rows?.length === 2 && rows }, 8000)
  check('Queries: a saved query reaches the sheet\'s Queries tab with a header row', !!queries && queries[0][3] === 'Query' && queries[1][1] === 'Smoke Tester' && queries[1][2] === 'saved' && /smoke/.test(queries[1][3]), JSON.stringify(queries || (await sheet()).Queries).slice(0, 300))
  check('  and is kept in the local ledger under the team project', (await forge.locator('#ledgerCount').innerText()).trim() === '1')
  await shot('queries')
  await app.getByRole('button', { name: 'Setup', exact: true }).click()
  check('Setup guide opens from the sidebar and covers the sheet and GitHub', (await app.getByRole('button', { name: /Copy the bridge script/ }).count()) === 1 && (await app.getByText('PIPELINE_TEAM_CODE').count()) > 0)
  await shot('setup')

  // A second project (its own sheet). A save made while A is active must land in A even if the user switches before delivery.
  const B = { id: 'proj-b', label: 'Project B', url: BRIDGE2, token: 'smoke-token', name: 'Smoke Tester' }
  await sw.evaluate(b => chrome.storage.local.get('pipelineTeams').then(s => chrome.storage.local.set({ pipelineTeams: [...s.pipelineTeams, b] })), B)
  await fetch(BRIDGE2, { method: 'POST', body: JSON.stringify({ token: 'smoke-token', action: 'dataBatch', sheetName: 'Archive', items: [{ capture: { url: 'https://b.test/only', title: 'Beta only item', sourceType: 'page', savedBy: 'Bea' } }] }) })
  await fetch(BRIDGE + '_fail', { method: 'POST', body: '{"on":true}' })
  await sw.evaluate(() => pipelineEnqueue({ kind: 'capture', capture: { url: 'https://stamp.test/1', title: 'Saved in A', sourceType: 'page' } }))
  await app.getByLabel('Team project').selectOption('proj-b')
  check('switching project makes B active', !!(await until(() => sw.evaluate(async () => (await chrome.storage.local.get('pipelineTeam')).pipelineTeam?.id === 'proj-b'))))
  await app.getByRole('button', { name: /Library/ }).first().click()
  check('Library shows project B\'s items, not A\'s', !!(await until(async () => (await app.getByText('Beta only item').count()) > 0, 8000)) && (await app.getByText('Smoke article').count()) === 0)
  await shot('library-project-b')
  await fetch(BRIDGE + '_fail', { method: 'POST', body: '{"on":false}' })
  const inA = await until(async () => (await archive()).some(r => r.URL === 'https://stamp.test/1'), 30000)
  check('a save made while A was active lands in sheet A after switching to B', !!inA && !(await archiveOf(BRIDGE2)).some(r => r.URL === 'https://stamp.test/1'))
  await app.getByLabel('Team project').selectOption('proj-a')
  check('switching back shows A\'s items', !!(await until(async () => (await app.getByText('Smoke article').count()) > 0 && (await app.getByText('Beta only item').count()) === 0, 8000)))

  // Wrong token: parked immediately, no retries.
  await setTeam('wrong')
  await sw.evaluate(() => pipelineEnqueue({ kind: 'capture', capture: { url: 'https://e.test/wrong', sourceType: 'page' } }))
  const wrong = await until(async () => { const s = await swStatus(); return s.parked === 1 && s })
  check('wrong token parks immediately', !!wrong, wrong && wrong.lastError)
  void status
} catch (e) {
  check('smoke run', false, e.stack)
} finally {
  check('no page errors', errors.length === 0, errors.join(' | '))
  await context.close()
  server.kill()
  server2.kill()
}
const failed = results.filter(r => !r).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
process.exit(failed ? 1 : 0)
