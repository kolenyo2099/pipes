import { describe, expect, it } from 'vitest'
import { buildHar, recordNetworkEvent, redactUrl } from './har.js'

describe('HAR evidence file', () => {
  it('keeps credentials out: secret headers dropped, secret query values masked wherever a URL is written', () => {
    const network = {}
    recordNetworkEvent(network, 'Network.requestWillBeSent', { requestId: '1', documentURL: 'https://a.example/p?session=abc', request: {
      url: 'https://a.example/api?token=s3cret&page=2', method: 'GET',
      headers: { Cookie: 'sid=1', 'X-Api-Key': 'k', 'X-CSRF-Token': 't', Referer: 'https://a.example/p?access_token=zzz', Accept: '*/*' } } })
    recordNetworkEvent(network, 'Network.responseReceived', { requestId: '1', response: { status: 302, headers: { location: 'https://a.example/cb?code=xyz', 'set-cookie': 'a=b' } } })
    const text = JSON.stringify(buildHar(network))
    for (const secret of ['s3cret', 'sid=1', '"k"', '"t"', 'zzz', 'xyz', 'abc', 'a=b']) expect(text).not.toContain(secret)
    expect(text).toContain('page=2')
    expect(text).toContain('"Accept"')
    expect(redactUrl('https://a.example/x?q=1#f')).toBe('https://a.example/x?q=1#f')
  })
  it('says so when it stopped recording', () => {
    const network = {}
    for (let i = 0; i <= 2000; i++) recordNetworkEvent(network, 'Network.requestWillBeSent', { requestId: String(i), request: { url: 'https://a.example/' } })
    expect(buildHar(network).log.entries).toHaveLength(2000)
    expect(buildHar(network).log.comment).toMatch(/Truncated/)
    expect(buildHar({}).log.comment).toBeUndefined()
  })
})
