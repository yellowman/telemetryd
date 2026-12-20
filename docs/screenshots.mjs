// Offline Phosphor previews. The browser only sees the embedded UI and these fixtures.
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

const sites = ['Alder', 'Juniper', 'Cedar', 'Larch', 'Birch', 'Aspen', 'Willow', 'Pine']
const places = ['Ridge', 'Valley', 'Creek', 'Grove', 'Meadow', 'Hill', 'Lake', 'Falls']
const pad = n => String(n).padStart(2, '0')
const bn = i => `BN-${pad(i + 1)}`
const rn = i => `RN-${String(i + 1).padStart(4, '0')}`
const name = i => sites[i % 8] + ' ' + places[Math.floor(i / 8) % 8]
const now = Date.now()
const ago = seconds => new Date(now - seconds * 1000).toISOString()
const uptime = 372645
const statuses = {conflict: 1, offline_reported: 2, unknown_upstream: 3, stale_unconfirmed: 4, online_observed: 1526}
const attention = Object.entries(statuses).flatMap(([status, count]) => Array(count).fill(status))
const summary = {
  active_streams: 64, bn_count: 65, rn_count: attention.length, rn_statuses: statuses,
  generated_at: ago(0), uptime_seconds: uptime,
  stats: {
    started_at: ago(uptime), updates: uptime * 428, missing_source_timestamp: 142,
    invalid_source_timestamp: 0, source_regressions: 7, exact_duplicates: 823,
    reported_duplicates: 18, repeated_values: 45637209, protocol_errors: 0, decode_errors: 0
  }
}
const fleet = attention.slice(0, 40).map((status, i) => ({
  id: rn(i), hostname: name(i), status, parent_bn_id: bn(status === 'unknown_upstream' ? 64 : i),
  age_seconds: [21, 1375, 356, 195, 192, 191, 243, 176, 144, 121][i] ?? i % 9
}))
const streams = Array.from({length: 65}, (_, i) => ({
  id: `stream-${100 + i}`, bn_id: bn(i), active: i < 64, close_reason: 'Disconnected',
  meta: {peer_host: `192.0.2.${i + 1}`, metadata: {'subscription-name': 'radio-state'}},
  last_message_at: ago(i === 64 ? 190 : i % 8), message_sequence: 37265 - i * 17
}))

// Use the same keyed paths as cmd/telemetrysim.
const readings = [
  ['dl-snr', '28.5'], ['active-connections', '24', 'uint64'], ['path-loss', '117.2'],
  ['ul-snr', '25.1'], ['rf-range', '1840'], ['hostname', '', 'string'],
  ['connected', 'true', 'bool'], ['dl-snr', '32.6'], ['path-loss', '123.8'], ['ul-snr', '21.7']
]
const records = Array.from({length: 250}, (_, i) => {
  const [metric, value, type = 'float64'] = readings[i % readings.length]
  const base = metric === 'hostname' || metric === 'active-connections'
  const index = (i * 7 + 12) % 64
  const stream = streams[index]
  const id = base ? stream.bn_id : rn(i + 100)
  const path = base ? (metric === 'hostname' ? '/system/state/hostname' : '/connections/global/state/active-connections')
    : `/connections/connection[device-id="${id}"]/state/${metric}`
  const age = Math.floor(i / 4)
  const missing = i === 5
  const samples = 6211 - i
  const repeats = ['hostname', 'connected'].includes(metric) ? samples - 1 : 4 + i % 19
  if (i < 64) stream.last_message_at = ago(age)
  return {
    kind: base ? 'bn' : 'rn', device_id: id, hostname: name(base ? index : i + 100),
    source_bn_id: stream.bn_id, parent_bn_id: base ? undefined : stream.bn_id,
    status: 'online_observed', status_reason: 'Recent telemetry',
    path, base_path: path.replace(/\[.*\]/, ''), keys: base ? {} : {'device-id': id},
    value_type: type, value_text: value || name(index),
    received_at: ago(age), age_seconds: age, first_seen_at: ago(uptime - 45), changed_at: ago(repeats === samples - 1 ? uptime - 45 : age),
    source_timestamp: missing ? undefined : ago(age + 1), source_age_seconds: age + 1,
    timestamp_quality: missing ? 'missing' : 'source', stream_id: stream.id, scope_id: 'radio-state',
    message_sequence: stream.message_sequence, observation_order: summary.stats.updates - i,
    samples, value_changes: samples - repeats - 1, repeated_values: repeats,
    exact_duplicates: 0, reported_duplicates: i === 3 ? 2 : 0, source_regressions: i === 2 ? 1 : 0
  }
})
const api = {
  '/v1/summary': summary,
  '/v1/attention/rns': {items: fleet, total: attention.length, problem_count: 10},
  '/v1/streams': {items: [streams[64], ...streams.slice(0, 64)]},
  '/v1/recent': {items: records, returned: records.length, scanned: 12418, matched: 12418, truncated: true}
}

async function response(request) {
  const {host, pathname} = new URL(request.url)
  if (host !== 'localhost') throw Error(request.url)
  if (Object.hasOwn(api, pathname)) return ['application/json', JSON.stringify(api[pathname])]
  const files = {
    '/ui/': ['text/html', 'index.html'], '/ui/app.js': ['text/javascript', 'app.js'],
    '/ui/app.css': ['text/css', 'app.css'], '/favicon.svg': ['image/svg+xml', 'favicon.svg']
  }
  const [mime, file] = files[pathname]
  return [mime, await readFile(new URL('../internal/httpapi/ui/' + file, import.meta.url))]
}

const profile = await mkdtemp(tmpdir() + '/telemetry-preview-')
const browser = spawn(process.env.CHROMIUM || 'chrome', [
  '--headless', '--disable-gpu', '--no-first-run', '--disable-background-networking',
  '--disable-sync', '--host-resolver-rules=MAP * ~NOTFOUND', '--remote-debugging-port=0',
  '--user-data-dir=' + profile, 'about:blank'
], {stdio:'ignore'})
const exited = new Promise(resolve => browser.on('close', resolve))
browser.on('error', err => console.error(err.message))
async function until(test) {
  for (let i=0; i<150; i++) {
    const result = await test()
    if (result) return result
    await delay(100)
  }
  throw Error('Timed out waiting for ' + test)
}
async function run() {
  const info = await until(() => readFile(profile+'/DevToolsActivePort','utf8').catch(()=>null))
  const targets = await (await fetch('http://127.0.0.1:'+info.split('\n')[0]+'/json/list')).json()
  const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl)
  await new Promise(resolve => ws.onopen = resolve)
  let id = 0
  const tasks = new Map()
  function call(method,params={}) {
    return new Promise((resolve,reject) => {
      tasks.set(++id,{resolve,reject})
      ws.send(JSON.stringify({method,params,id}))
    })
  }
  ws.onmessage = async e => {
    const m = JSON.parse(e.data)
    if (m.id) {
      const task = tasks.get(m.id)
      tasks.delete(m.id)
      if (m.error) task.reject(Error(m.error.message))
      else task.resolve(m.result)
    } else if (m.method === 'Fetch.requestPaused') {
      const {requestId,request} = m.params
      const [value,content] = await response(request)
      await call('Fetch.fulfillRequest',{requestId,responseCode:200,body:Buffer.from(content).toString('base64'),
        responseHeaders:[{name:'Content-Type',value:value||'application/octet-stream'}]})
    } else if (m.method === 'Runtime.exceptionThrown') throw Error(m.params.exceptionDetails.text)
  }
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate',{expression,returnByValue:true})
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception.description)
    return result.result.value
  }
  const click = selector => evaluate('document.querySelector('+JSON.stringify(selector)+').click()')
  async function capture(name, start, end, padding = 0) {
    await delay(160)
    const clip = await evaluate(`(() => {
      const first = document.querySelector('${start}').getBoundingClientRect()
      const last = document.querySelector('${end}').getBoundingClientRect()
      const pad = ${padding}
      return {x: Math.floor(first.left - pad), y: Math.floor(first.top + scrollY - pad),
        width: Math.ceil(first.width + 2*pad), height: Math.ceil(last.bottom - first.top + 2*pad), scale: 1}
    })()`)
    if (await evaluate('document.documentElement.scrollWidth > innerWidth || !document.querySelector("#notice.hidden")')) {
      throw Error('Check page layout or API response for ' + name)
    }
    if (await evaluate('/undefined|NaN/.test(document.body.innerText)')) throw Error('Invalid data in ' + name)
    console.log(name, clip)
    const result = await call('Page.captureScreenshot', {clip, captureBeyondViewport:true})
    await writeFile(new URL(name+'-preview.png', import.meta.url), Buffer.from(result.data, 'base64'))
  }

  const resize = (width, height) => call('Emulation.setDeviceMetricsOverride',
    {width, height, deviceScaleFactor:1, mobile:false})
  await resize(1480, 1320)
  await call('Runtime.enable')
  await call('Fetch.enable', {patterns:[{urlPattern:'*'}]})
  await call('Page.navigate', {url:'http://localhost/ui/'})
  await until(() => evaluate('document.querySelectorAll("#capture-rows tr[data-record-index]").length === 250'))
  await until(() => evaluate('document.querySelector("#connection-pill")?.dataset.state === "live"'))
  await capture('phosphor-console', 'body', '#capture-rows tr:nth-child(9)')
  await click('#capture-rows tr:nth-child(3)')
  await capture('record', '#record-dialog', '#record-dialog', 16)
  await click('#record-dialog [data-close-dialog]')
  await resize(850, 1460)
  await click('[aria-controls="fleet"]')
  await capture('rn', '.explorer', '#rn-rows tr:nth-child(10)')
  await click('[aria-controls="streams"]')
  await capture('streams', '.explorer', '.stream-item:nth-child(11)')
  await call('Browser.close')
}

try {
  await run()
} finally {
  if (browser.exitCode === null) browser.kill()
  await exited
  await rm(profile,{recursive:true,force:true})
}
