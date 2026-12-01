// Map reconnaissance over the HTTP API, for the gulp tasks `survey` and
// `worldMap` (see gulpfile.js and season12/tooling.md). No game code runs and
// no vision is needed: both read what the web client's map and room views
// read, so they work before a spawn is placed.
//
//   survey    GET /api/game/room-objects for every room of a square, one
//             request per room (global limit 120 a minute, paced under it)
//   worldMap  POST /api/game/map-stats for a list of rooms (60 an hour, so
//             the rooms go out in a few big chunks): which rooms exist, who
//             owns them, the mineral of each
//
// Same SCREEPS_WORLD / SCREEPS_SHARD selection as console-tools.js.

'use strict'

const fs = require('fs')
const path = require('path')
const consoleTools = require('./console-tools')

const ROOT = __dirname

// ---------------------------------------------------------------------------
// Room names

const ROOM_RE = /^([WE])(\d+)([NS])(\d+)$/

// World coordinates as the engine's terminal network uses them: E0 = 0,
// W0 = -1, S0 = 0, N0 = -1 (x grows east, y grows south).
function parseRoom(name) {
  const m = ROOM_RE.exec(name)
  if (!m) return null
  let x = +m[2]
  let y = +m[4]
  if (m[1] === 'W') x = -x - 1
  if (m[3] === 'N') y = -y - 1
  return { x, y }
}

function roomName(x, y) {
  return (x < 0 ? 'W' + (-x - 1) : 'E' + x) + (y < 0 ? 'N' + (-y - 1) : 'S' + y)
}

// highway | core | sk | room, from the name alone.
function roomKind(name) {
  const m = ROOM_RE.exec(name)
  if (!m) return 'invalid'
  const a = +m[2] % 10
  const b = +m[4] % 10
  if (a === 0 || b === 0) return a === 0 && b === 0 ? 'crossing' : 'highway'
  if (a === 5 && b === 5) return 'core'
  if (a >= 4 && a <= 6 && b >= 4 && b <= 6) return 'sk'
  return 'room'
}

function roomsAround(center, range) {
  const c = parseRoom(center)
  if (!c) throw new Error(`bad room name "${center}"`)
  const out = []
  for (let y = c.y - range; y <= c.y + range; y++) {
    for (let x = c.x - range; x <= c.x + range; x++) out.push(roomName(x, y))
  }
  return out
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ---------------------------------------------------------------------------
// Room summaries

// Object types every world has; anything else is printed in full the first
// time it is seen, which is how a season's new objects show up.
const KNOWN_TYPES = new Set([
  'controller', 'source', 'mineral', 'terminalNode', 'keeperLair', 'creep', 'powerCreep',
  'energy', 'tombstone', 'ruin', 'constructionSite', 'road', 'constructedWall', 'rampart',
  'spawn', 'extension', 'link', 'storage', 'tower', 'observer', 'powerSpawn', 'extractor',
  'lab', 'terminal', 'container', 'nuker', 'factory', 'invaderCore', 'powerBank', 'deposit',
  'portal', 'nuke',
])

function summarise(room, res) {
  const users = {}
  for (const [id, u] of Object.entries(res.users || {})) users[id] = u.username
  const who = (id) => (id === undefined ? undefined : users[id] || id)
  const objects = res.objects || []
  const s = { room, kind: roomKind(room), n: objects.length }
  const counts = {}
  for (const o of objects) counts[o.type] = (counts[o.type] || 0) + 1
  s.counts = counts

  const sources = objects.filter((o) => o.type === 'source')
  if (sources.length) s.sources = sources.map((o) => [o.x, o.y])
  const mineral = objects.find((o) => o.type === 'mineral')
  if (mineral) s.mineral = { type: mineral.mineralType, density: mineral.density, amount: mineral.mineralAmount, x: mineral.x, y: mineral.y }
  const ctrl = objects.find((o) => o.type === 'controller')
  if (ctrl) {
    s.controller = { x: ctrl.x, y: ctrl.y, level: ctrl.level || 0 }
    if (ctrl.user) s.controller.owner = who(ctrl.user)
    if (ctrl.reservation) s.controller.reserved = who(ctrl.reservation.user)
    if (ctrl.safeMode) s.controller.safeMode = ctrl.safeMode
  }
  const node = objects.find((o) => o.type === 'terminalNode')
  if (node) s.node = { x: node.x, y: node.y, hits: node.hits, active: !!node.active }
  const lairs = objects.filter((o) => o.type === 'keeperLair')
  if (lairs.length) s.lairs = lairs.length
  const core = objects.find((o) => o.type === 'invaderCore')
  if (core) s.invaderCore = { x: core.x, y: core.y, level: core.level, deployTime: core.deployTime, decayTime: (core.effects || []).map((e) => e.endTime) }
  const banks = objects.filter((o) => o.type === 'powerBank')
  if (banks.length) s.powerBanks = banks.map((o) => ({ x: o.x, y: o.y, power: o.store && o.store.power, decayTime: o.decayTime, hits: o.hits }))
  const deposits = objects.filter((o) => o.type === 'deposit')
  if (deposits.length) s.deposits = deposits.map((o) => ({ x: o.x, y: o.y, type: o.depositType, harvested: o.harvested, decayTime: o.decayTime }))
  const creeps = objects.filter((o) => o.type === 'creep')
  if (creeps.length) {
    s.creeps = {}
    for (const c of creeps) s.creeps[who(c.user)] = (s.creeps[who(c.user)] || 0) + 1
  }
  const novel = objects.filter((o) => !KNOWN_TYPES.has(o.type))
  if (novel.length) s.novel = novel
  return s
}

function line(s) {
  const bits = [s.room.padEnd(7), s.kind.padEnd(8)]
  if (s.missing) return bits.concat('(no such room)').join(' ')
  if (s.controller) {
    const c = s.controller
    bits.push(c.owner ? `${c.owner} rcl${c.level}` : c.reserved ? `reserved:${c.reserved}` : 'free')
  }
  if (s.sources) bits.push(`src${s.sources.length}`)
  if (s.mineral) bits.push(`${s.mineral.type}${'.'.repeat(0)}(d${s.mineral.density})`)
  if (s.node) bits.push(`node@${s.node.x},${s.node.y}${s.node.active ? '' : ' INACTIVE'}${s.node.hits < 2e6 ? ' hits ' + s.node.hits : ''}`)
  if (s.lairs) bits.push(`lairs${s.lairs}`)
  if (s.invaderCore) bits.push(`core L${s.invaderCore.level}`)
  if (s.powerBanks) bits.push(`powerBank x${s.powerBanks.length}`)
  if (s.deposits) bits.push(`deposit ${s.deposits.map((d) => d.type).join(',')}`)
  if (s.creeps) bits.push(`creeps ${JSON.stringify(s.creeps)}`)
  if (s.novel) bits.push(`NEW ${[...new Set(s.novel.map((o) => o.type))].join(',')}`)
  return bits.join(' ')
}

// ---------------------------------------------------------------------------
// Tasks

function outDir() {
  const dir = path.join(ROOT, 'season12', 'survey')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

// Every room of the square of `range` rooms around `center`. Writes
// season12/survey/<center>-r<range>.json (the summaries; novel objects in
// full) and prints one line a room. paceMs between requests.
async function survey(credentials, { center, range = 5, paceMs = 550, quiet = false } = {}) {
  const world = consoleTools.worldFromEnv()
  const shard = consoleTools.shardFor(world)
  const api = consoleTools.makeClient(credentials, world)
  const rooms = roomsAround(center, range)
  const out = { world, shard, center, range, at: new Date().toISOString(), rooms: {} }
  const seenNovel = new Set()
  console.log(`# survey ${center} range ${range}: ${rooms.length} rooms on ${shard}, about ${Math.ceil(rooms.length * paceMs / 1000)} s`)
  for (const room of rooms) {
    let res
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        res = await api.gameRoomObjects(room, shard)
        break
      } catch (err) {
        const msg = String(err && err.message)
        if (attempt === 3) throw err
        console.error(`# ${room}: ${msg.slice(0, 120)}; waiting`)
        await sleep(/429|rate/i.test(msg) ? 30000 : 3000)
      }
    }
    let s
    if (!res || !res.ok || !(res.objects || []).length) {
      s = { room, kind: roomKind(room), missing: true }
    } else {
      s = summarise(room, res)
      for (const o of s.novel || []) {
        if (seenNovel.has(o.type)) continue
        seenNovel.add(o.type)
        console.log(`# new object type "${o.type}" in ${room}: ${JSON.stringify(o)}`)
      }
    }
    out.rooms[room] = s
    if (!quiet) console.log(line(s))
    await sleep(paceMs)
  }
  const file = path.join(outDir(), `${center}-r${range}.json`)
  fs.writeFileSync(file, JSON.stringify(out, null, 1))
  const minerals = {}
  let inactive = 0
  for (const s of Object.values(out.rooms)) {
    if (s.mineral) minerals[s.mineral.type] = (minerals[s.mineral.type] || 0) + 1
    if (s.node && !s.node.active) inactive++
  }
  console.log(`# minerals ${JSON.stringify(minerals)}; inactive nodes ${inactive}; new types ${[...seenNovel].join(',') || 'none'}`)
  console.log(`# wrote ${path.relative(ROOT, file)}`)
  return out
}

// map-stats for a square (the whole world by default): which rooms exist
// (the ones outside the world's borders are dropped), owner and mineral per
// room; {} is a room with neither (a highway). Writes
// season12/survey/world.json, or world-<center>-r<range>.json for a part.
async function worldMap(credentials, { center = 'E0S0', range = 51, chunk = 900 } = {}) {
  const world = consoleTools.worldFromEnv()
  const shard = consoleTools.shardFor(world)
  const api = consoleTools.makeClient(credentials, world)
  const rooms = roomsAround(center, range)
  const out = { world, shard, center, range, at: new Date().toISOString(), rooms: {}, users: {} }
  for (let i = 0; i < rooms.length; i += chunk) {
    const res = await api.gameMapStats(rooms.slice(i, i + chunk), 'minerals0', shard)
    if (!res || !res.ok) throw new Error(`map-stats failed: ${JSON.stringify(res).slice(0, 300)}`)
    for (const [id, u] of Object.entries(res.users || {})) out.users[id] = u.username
    for (const [room, st] of Object.entries(res.stats || {})) {
      if (st.status === 'out of borders') continue
      const r = {}
      if (st.status !== 'normal') r.status = st.status
      if (st.own) r.own = { user: (res.users[st.own.user] || {}).username || st.own.user, level: st.own.level }
      if (st.minerals0) r.mineral = st.minerals0.type + st.minerals0.density
      if (st.sign) r.sign = st.sign.text
      if (st.novice) r.novice = st.novice
      if (st.respawnArea) r.respawnArea = st.respawnArea
      out.rooms[room] = r
    }
    await sleep(1500)
  }
  const names = Object.keys(out.rooms)
  const xs = names.map((n) => parseRoom(n).x)
  const ys = names.map((n) => parseRoom(n).y)
  const minerals = {}
  const owners = {}
  const statuses = {}
  for (const r of Object.values(out.rooms)) {
    if (r.mineral) minerals[r.mineral[0]] = (minerals[r.mineral[0]] || 0) + 1
    if (r.own) owners[r.own.user] = (owners[r.own.user] || 0) + 1
    statuses[r.status || 'normal'] = (statuses[r.status || 'normal'] || 0) + 1
  }
  const file = path.join(outDir(), center === 'E0S0' && range === 51 ? 'world.json' : `world-${center}-r${range}.json`)
  fs.writeFileSync(file, JSON.stringify(out))
  console.log(`# ${names.length} rooms of ${rooms.length} asked; x ${roomName(Math.min(...xs), 0).replace(/S0$/, '')}..${roomName(Math.max(...xs), 0).replace(/S0$/, '')}, y ${roomName(0, Math.min(...ys)).replace(/^E0/, '')}..${roomName(0, Math.max(...ys)).replace(/^E0/, '')}`)
  console.log(`# status ${JSON.stringify(statuses)}`)
  console.log(`# minerals ${JSON.stringify(minerals)}`)
  console.log(`# owners ${JSON.stringify(owners)}`)
  console.log(`# wrote ${path.relative(ROOT, file)}`)
  return out
}

// A room drawn as 50 x 50 characters: terrain (# wall, ~ swamp, . plain)
// under one letter an object, the legend printed below it. No vision
// needed (room-terrain and room-objects).
const MAP_GLYPHS = {
  controller: 'C', source: 'S', mineral: 'M', terminalNode: 'N', keeperLair: 'K', invaderCore: 'I',
  powerBank: 'P', deposit: 'D', portal: 'O', spawn: 's', extension: 'e', tower: 't', storage: 'G',
  terminal: 'T', lab: 'l', link: 'k', factory: 'f', powerSpawn: 'p', nuker: 'n', observer: 'o',
  extractor: 'x', container: 'c', rampart: 'r', constructedWall: 'w', road: '=', constructionSite: '+',
  creep: '@', powerCreep: '@', tombstone: 'x', ruin: 'x', energy: '$', nuke: '!',
}
// Drawn over whatever shares the tile, most telling last.
const MAP_ORDER = ['road', 'rampart', 'constructedWall', 'energy', 'tombstone', 'ruin', 'container', 'constructionSite',
  'extension', 'link', 'lab', 'extractor', 'tower', 'observer', 'nuker', 'powerSpawn', 'factory', 'spawn', 'storage',
  'terminal', 'keeperLair', 'portal', 'deposit', 'powerBank', 'invaderCore', 'mineral', 'source', 'controller',
  'terminalNode', 'creep', 'powerCreep', 'nuke']

async function roomMap(credentials, room) {
  const world = consoleTools.worldFromEnv()
  const shard = consoleTools.shardFor(world)
  const api = consoleTools.makeClient(credentials, world)
  const terrainRes = await api.gameRoomTerrain(room, shard)
  const terrain = terrainRes && terrainRes.terrain && terrainRes.terrain[0] && terrainRes.terrain[0].terrain
  if (!terrain) {
    console.error(`# no terrain for ${room} on ${shard}: ${JSON.stringify(terrainRes).slice(0, 200)}`)
    process.exitCode = 1
    return
  }
  const res = await api.gameRoomObjects(room, shard)
  const grid = []
  for (let y = 0; y < 50; y++) {
    const row = []
    for (let x = 0; x < 50; x++) {
      const t = +terrain[y * 50 + x]
      row.push(t & 1 ? '#' : t & 2 ? '~' : '.')
    }
    grid.push(row)
  }
  const objects = ((res && res.objects) || []).slice()
  const rank = (o) => { const i = MAP_ORDER.indexOf(o.type); return i < 0 ? MAP_ORDER.length : i }
  objects.sort((a, b) => rank(a) - rank(b))
  const used = new Map()
  for (const o of objects) {
    if (o.x === undefined || o.y === undefined) continue
    const glyph = MAP_GLYPHS[o.type] || '?'
    grid[o.y][o.x] = glyph
    used.set(o.type, glyph)
  }
  console.log('   ' + Array.from({ length: 50 }, (_, x) => x % 10).join(''))
  grid.forEach((row, y) => console.log(String(y).padStart(2) + ' ' + row.join('')))
  console.log(`${room} ${shard}: # wall ~ swamp . plain  ` + [...used].map(([type, g]) => `${g} ${type}`).join('  '))
}

// What the season server says about itself: the season and its chronicle
// posts (the page needs a browser login, the API only the token), the
// server's feature flags and custom object types, the tick, and how many
// orders the market holds per resource. With full, the posts' whole text.
function htmlText(html) {
  return String(html)
    .replace(/<svg[\s\S]*?<\/svg>/g, '')
    .replace(/<\/(p|li|h\d|div)>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim()
}

async function seasonInfo(credentials, { full = false } = {}) {
  const world = consoleTools.worldFromEnv()
  const shard = consoleTools.shardFor(world)
  const api = consoleTools.makeClient(credentials, world)
  const get = (p, params) => api.req('GET', p, params).catch((err) => ({ error: String(err && err.message).slice(0, 200) }))

  const season = await get('/api/seasons/current')
  if (season && season.title) {
    console.log(`# ${season.title}: ${season.startDate} .. ${season.endDate} (id ${season._id})`)
    const posts = await get(`/api/seasons/${season._id}/posts`)
    for (const p of (posts && posts.list) || []) {
      const text = htmlText(p.content)
      console.log(`# post "${p.title}" ${p.createdAt}${p.updatedAt !== p.createdAt ? ' updated ' + p.updatedAt : ''}${p.hot ? ' HOT' : ''} (${text.length} chars)`)
      if (full) console.log(text + '\n')
    }
  } else {
    console.log(`# no current season on ${world}: ${JSON.stringify(season).slice(0, 200)}`)
  }

  const version = await get('/api/version')
  const data = (version && version.serverData) || {}
  console.log(`# features: ${(data.features || []).map((x) => x.name + '@' + x.version).join(', ') || 'none'}`)
  const custom = Object.keys(data.customObjectTypes || {})
  console.log(`# custom object types: ${custom.join(', ') || 'none'}`)
  if (full && custom.length) console.log(JSON.stringify(data.customObjectTypes, null, 1))
  console.log(`# users ${version && version.users}, shards ${JSON.stringify(data.shards)}`)

  const time = await get('/api/game/time', { shard })
  console.log(`# tick ${time && time.time} on ${shard}`)
  const status = await get('/api/user/world-status')
  console.log(`# our world status: ${status && status.status}`)
  const index = await get('/api/game/market/orders-index', { shard })
  const list = (index && index.list) || []
  console.log(`# market: ${list.length} resources with orders${index && index.error ? ' (' + index.error + ')' : ''}`)
  if (list.length) {
    console.log(list.map((r) => `${r._id}:${r.buying || 0}b/${r.selling || 0}s`).join(' '))
  }
}

function argValue(flag, argv = process.argv) {
  const i = argv.indexOf(flag)
  return i !== -1 ? argv[i + 1] : undefined
}

module.exports = { parseRoom, roomName, roomKind, roomsAround, summarise, survey, worldMap, seasonInfo, roomMap, argValue }
