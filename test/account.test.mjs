// The account against a host that is played here: what is kept, what the person is told, and what is never said.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ChatError } from '../backend/http.js'
import { PAGES, say, WHYS } from '../backend/words.js'
import { ID, refusal, rig, SECRET, settle, why } from './rig.mjs'

const limit = { timeout: 3000 }
const ALL = ['chat.spaces.readonly', 'chat.messages.readonly', 'chat.users.readstate', 'directory.readonly'].map((s) => `https://www.googleapis.com/auth/${s}`)
/** Google's answers for somebody else. */
const MIRA = {
  spaces: {},
  me: { resourceName: 'people/7', names: [{ displayName: 'Mira Lang' }], emailAddresses: [{ value: 'mira@harbor.example' }] },
  own: { results: [{ message: { sender: { name: 'users/7' } } }] },
}
const mira = async (_, name) => MIRA[name] ?? {}

test('a sign-in: what Google is asked for, who it is, and what is kept', limit, async () => {
  const r = rig()
  await r.begin()
  assert.deepEqual(r.status(), { state: 'signedOut', email: null, hasClient: true, problem: null })
  assert.deepEqual(await r.account.signIn(), { started: true })
  assert.equal(r.status().state, 'waiting')
  assert.deepEqual(r.asked[0].provider, {
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    clientId: ID,
    clientSecret: SECRET,
    scopes: ALL,
    params: { access_type: 'offline', prompt: 'consent' },
  })
  r.asked[0].yes(r.token('AT-1'))
  await settle()
  assert.deepEqual(r.status(), { state: 'signedIn', email: 'sam@harbor.example', hasClient: true, problem: null })
  assert.deepEqual(r.called, [
    { name: 'spaces', args: { one: true }, token: 'AT-1' },
    { name: 'me', args: {}, token: 'AT-1' },
    { name: 'own', args: {}, token: 'AT-1' },
  ])
  assert.deepEqual(JSON.parse(r.kept), { clientId: ID, grant: 'G-1', user: 'users/1', email: 'sam@harbor.example', name: 'Sam Rivers', owner: 'O-1' })
  assert.deepEqual([r.account.user, r.account.name], ['users/1', 'Sam Rivers'])
  assert.doesNotMatch(JSON.stringify([r.kept, r.said]), /AT-|SECRET/)
})

test('after a restart it is signed in, with a new token', limit, async () => {
  const r = rig({ kept: { clientId: ID, grant: 'G-1', email: 'sam@harbor.example' } })
  await r.account.start()
  assert.deepEqual([r.status().state, r.status().email], ['signedIn', 'sam@harbor.example'])
  await r.account.check()
  assert.deepEqual([r.refreshed, r.called.map((c) => c.token)], [['G-1'], ['AT-2', 'AT-2', 'AT-2']])
})

test('no sign-in without a client, or with something that is none', limit, async () => {
  for (const [o, want] of [
    [{ clientId: '' }, 'noClient'],
    [{ secret: null }, 'noClient'],
    [{ secret: '  ' }, 'noClient'],
    [{ clientId: 'GOCSPX-the-secret-by-mistake' }, 'badId'],
    [{ clientId: `${ID} ${ID}` }, 'badId'],
  ]) {
    const r = rig(o)
    await r.begin()
    assert.deepEqual(await r.account.signIn(), { started: false })
    assert.equal(why(r), want, JSON.stringify(o))
    assert.deepEqual([r.asked, r.status().state], [[], 'signedOut'])
    // Told no longer once it is another.
    r.values = { clientId: ID }
    r.secret = SECRET
    r.account.settings(r.values)
    await r.account.look()
    assert.deepEqual([why(r), r.status().hasClient], [null, true])
  }
  // Spaces that came along with the copy.
  const r = rig({ clientId: ` ${ID}\n`, secret: `${SECRET} ` })
  await r.begin()
  await r.account.signIn()
  assert.deepEqual([r.asked[0].provider.clientId, r.asked[0].provider.clientSecret], [ID, SECRET])
})

test('what Google or the daemon refuses is said, and nothing is kept', limit, async () => {
  const cases = { denied: 'denied', invalidClient: 'wrongClient', timeout: 'timeout', elsewhere: 'elsewhere', busy: 'busy', noClick: 'noClick', noClient: 'noClick', locked: 'locked', badResponse: 'failed', somethingNew: 'failed' }
  for (const [reason, want] of Object.entries(cases)) {
    const r = rig()
    await r.begin()
    await r.account.signIn()
    r.asked[0].no(reason)
    await settle()
    assert.deepEqual([r.status().state, why(r), r.kept], ['signedOut', want, null], reason)
  }
  // The daemon's limit on pages opened has a code and no reason.
  const r = rig()
  await r.begin()
  await r.account.signIn()
  r.asked[0].no(undefined, 'limited')
  await settle()
  assert.equal(why(r), 'limited')
})

test('less than was asked for: the sign-in is given back, and an earlier one stays', limit, async () => {
  const r = rig()
  await r.begin()
  await r.signIn({ grantedScopes: ['openid'] })
  assert.deepEqual([r.status().state, why(r), r.forgotten, r.kept, r.called], ['signedOut', 'noAccess', ['G-1'], null, []])

  const again = rig({ kept: { clientId: ID, grant: 'G-0', email: 'sam@harbor.example' } })
  await again.begin()
  await again.signIn({ grantedScopes: [] })
  assert.deepEqual([again.status().state, why(again), again.forgotten], ['signedIn', 'noAccess', ['G-1']])
  assert.equal(JSON.parse(again.kept).grant, 'G-0')
})

test('a sign-in that ran out is forgotten, and why is kept over a restart', limit, async () => {
  for (const [reason, want] of [['invalidGrant', 'ended'], ['invalidClient', 'wrongClient'], ['notFound', 'lost']]) {
    const r = rig({ kept: { clientId: ID, grant: 'G-1', email: 'sam@harbor.example' } })
    r.refresh = async () => {
      throw refusal(reason)
    }
    await r.begin()
    assert.deepEqual([r.status().state, r.status().email, why(r), r.forgotten], ['signedOut', null, want, ['G-1']])
    assert.deepEqual(JSON.parse(r.kept), { clientId: ID, email: 'sam@harbor.example', owner: 'O-1', ended: want })
    const later = rig({ kept: JSON.parse(r.kept) })
    await later.begin()
    assert.deepEqual([why(later), later.refreshed], [want, []])
    await assert.rejects(later.account.call('spaces', {}), { name: 'AccountError', why: want })
    await later.signIn()
    assert.deepEqual([later.status().state, why(later)], ['signedIn', null])
  }
})

test('Google out of reach, or a locked store, ends no sign-in', limit, async () => {
  const r = rig({ kept: { clientId: ID, grant: 'G-1', email: 'sam@harbor.example' } })
  for (const [reason, want] of [['badResponse', 'network'], ['timeout', 'network'], ['denied', 'refused'], ['locked', 'locked']]) {
    r.refresh = async () => {
      throw refusal(reason)
    }
    await r.begin()
    assert.deepEqual([r.status().state, r.status().email, why(r)], ['signedIn', 'sam@harbor.example', want], reason)
  }
  r.refresh = async () => r.token('AT-2')
  await r.account.check()
  assert.deepEqual([r.status().state, why(r), r.forgotten], ['signedIn', null, []])

  const shut = rig({ kept: { clientId: ID, grant: 'G-1' } })
  shut.locked = true
  await shut.begin()
  assert.equal(why(shut), 'locked')
  shut.locked = false
  await shut.account.check()
  assert.deepEqual([shut.status().state, why(shut)], ['signedIn', null])
})

test('a sign-in that cannot be kept is none', limit, async () => {
  const r = rig()
  await r.begin()
  await r.account.signIn()
  r.locked = true
  r.asked[0].yes(r.token('AT-1'))
  await settle()
  assert.deepEqual([r.status().state, why(r), r.toForget, r.kept], ['signedOut', 'locked', ['G-1'], null])
})

test('a token is renewed a minute early, once for all, and when Google Chat does not take it', limit, async () => {
  const r = rig()
  await r.begin()
  await r.signIn()
  r.now += 3_600_000 - 61_000
  await r.account.call('spaces', {})
  assert.deepEqual(r.refreshed, [])
  r.now += 2_000
  r.refresh = async () => r.token('AT-2')
  await Promise.all([1, 2, 3].map(() => r.account.call('spaces', {})))
  assert.deepEqual([r.refreshed, r.called.slice(-3).map((c) => c.token)], [['G-1'], ['AT-2', 'AT-2', 'AT-2']])

  // Taken away at Google before its time: one more try with a new one.
  r.google = async (token) => {
    if (token === 'AT-2') throw new ChatError('auth', 'no')
    return {}
  }
  r.refresh = async () => r.token('AT-3')
  await r.account.call('spaces', {})
  assert.deepEqual([r.called.at(-1).token, why(r)], ['AT-3', null])
  r.google = async () => {
    throw new ChatError('auth', 'no')
  }
  await assert.rejects(r.account.call('spaces', {}), { kind: 'auth' })
  assert.deepEqual([r.status().state, why(r)], ['signedOut', 'ended'])
})

test('what Google Chat refuses is said until it answers again; a call given up is no problem of the account', limit, async () => {
  const r = rig()
  await r.begin()
  await r.signIn()
  for (const [kind, want] of [['apiOff', 'apiOff'], ['scope', 'noAccess'], ['refused', 'refused'], ['busy', 'wait'], ['bad', 'odd'], ['network', 'network'], ['personal', 'personal'], ['noApp', 'noApp'], ['notFound', 'odd'], ['cancelled', null]]) {
    r.google = async () => {
      throw new ChatError(kind, 'no')
    }
    await assert.rejects(r.account.call('spaces', {}), { kind })
    assert.deepEqual([r.status().state, why(r)], ['signedIn', want], kind)
    r.google = async () => ({})
    await r.account.call('spaces', {})
    // Reading goes without the Chat app configuration: only a mark that is taken shows that it is there.
    assert.equal(why(r), kind === 'noApp' ? 'noApp' : null)
    await r.account.call('setSpaceRead', {})
    assert.equal(why(r), null)
  }
})

test('Cancel, and a second Sign in, give up the one that waits', limit, async () => {
  const r = rig()
  await r.begin()
  await r.account.signIn()
  r.account.cancel()
  await settle()
  assert.deepEqual([r.asked[0].signal.aborted, r.status().state, why(r)], [true, 'signedOut', null])

  await r.account.signIn()
  await r.account.signIn()
  assert.deepEqual([r.asked.length, r.asked[1].signal.aborted, r.asked[2].signal.aborted, r.waited], [3, true, false, [100]])
  assert.equal(r.status().state, 'waiting')
  r.asked[2].yes(r.token('AT-1'))
  await settle()
  assert.equal(r.status().state, 'signedIn')
})

test('Sign out forgets it here, also one that is just coming', limit, async () => {
  const r = rig()
  await r.begin()
  await r.signIn()
  await r.account.signOut()
  assert.deepEqual(r.status(), { state: 'signedOut', email: null, hasClient: true, problem: null })
  assert.deepEqual([r.forgotten, r.kept, r.marks.size], [['G-1'], null, 0])
  await assert.rejects(r.account.call('spaces', {}), { why: null })

  await r.account.signIn()
  const [last] = r.asked.slice(-1)
  // The daemon's answer was on its way when the person signed out.
  last.yes(r.token('AT-9', { grant: 'G-9' }))
  await r.account.signOut()
  await settle()
  assert.deepEqual([r.status().state, r.forgotten.includes('G-9'), r.kept], ['signedOut', true, null])
})

test('another client ID: the sign-in stays until there is a new one, which takes its place', limit, async () => {
  const r = rig()
  await r.begin()
  await r.signIn()
  r.values = { clientId: `9${ID}` }
  r.account.settings(r.values)
  await settle()
  assert.deepEqual([r.status().state, why(r), r.status().problem.signIn], ['signedIn', 'otherClient', true])
  await r.signIn({ grant: 'G-2' })
  assert.deepEqual([r.status().state, why(r), r.forgotten], ['signedIn', null, ['G-1']])
  assert.deepEqual(JSON.parse(r.kept).clientId, `9${ID}`)
})

test('a sign-out with the store locked is not undone: by Check again, by Sign in, or by a restart', limit, async () => {
  const left = async () => {
    const r = rig({ kept: { clientId: ID, grant: 'G-1', email: 'sam@harbor.example' } })
    await r.begin()
    r.locked = true
    await r.account.signOut()
    assert.deepEqual([r.status().state, why(r), r.forgotten], ['signedOut', 'leaving', []])
    // Nothing of the account is in the mark.
    assert.deepEqual([...r.marks], [['signedOut', true]])
    await r.account.check()
    assert.equal(why(r), 'leaving')
    return r
  }
  const over = (r) => assert.deepEqual([r.status().state, why(r), r.forgotten, r.kept, r.marks.size], ['signedOut', null, ['G-1'], null, 0])

  const r = await left()
  r.locked = false
  await r.account.check()
  over(r)

  const later = (await left()).again()
  later.locked = true
  await later.begin()
  assert.deepEqual([later.status().state, why(later)], ['signedOut', 'leaving'])
  later.locked = false
  await later.account.check()
  over(later)
  assert.deepEqual(later.called, [])

  const next = (await left()).again()
  await next.begin()
  over(next)

  const anew = await left()
  await anew.account.signIn()
  assert.deepEqual([why(anew), anew.asked.length], ['leaving', 0])
  anew.locked = false
  await anew.signIn({ grant: 'G-2' })
  assert.deepEqual([anew.status().state, why(anew), anew.forgotten, anew.marks.size], ['signedIn', null, ['G-1'], 0])
  assert.equal(JSON.parse(anew.kept).grant, 'G-2')
  const kept = anew.again()
  await kept.begin()
  assert.equal(kept.status().state, 'signedIn')
})

test('a sign-out nothing of which could be written goes on by itself', limit, async () => {
  const r = rig({ kept: { clientId: ID, grant: 'G-1', email: 'sam@harbor.example' } })
  await r.begin()
  r.locked = r.full = true
  await r.account.signOut()
  await settle()
  assert.deepEqual([why(r), r.marks.size, r.waited], ['leaving', 0, [5_000]])
  // The mark at least, once the storage takes it: a restart does not undo the sign-out any more.
  r.full = false
  r.wake()
  await settle()
  assert.deepEqual([[...r.marks], r.waited], [[['signedOut', true]], [5_000, 10_000]])
  r.locked = false
  r.wake()
  await settle()
  assert.deepEqual([why(r), r.forgotten, r.kept, r.marks.size, r.waited.length], [null, ['G-1'], null, 0, 2])
})

/** A promise to be settled by hand. */
const gate = () => {
  const g = {}
  g.done = new Promise((yes, no) => Object.assign(g, { yes, no }))
  return g
}

test('an earlier sign-in is forgotten only once the new one is known and kept', limit, async () => {
  const r = rig({ kept: { clientId: ID, grant: 'G-0', email: 'sam@harbor.example' } })
  await r.begin()
  r.did.length = 0
  r.google = async (_, name) => (assert.deepEqual(r.did, []), MIRA[name])
  await r.signIn({ grant: 'G-9' })
  assert.deepEqual([r.did, r.status().email], [['keep G-9', 'forget G-0'], 'mira@harbor.example'])
})

test('Cancel and Sign out win at every step after Google’s answer', limit, async () => {
  for (const end of ['cancel', 'signOut']) {
    for (const step of ['profile', 'keep']) {
      const r = rig({ kept: { clientId: ID, grant: 'G-0', email: 'sam@harbor.example' } })
      await r.begin()
      await r.account.signIn()
      const held = gate()
      let signal
      if (step === 'profile') r.google = (_, __, s) => ((signal = s), held.done)
      else r.holdKeep = held.done
      r.asked[0].yes(r.token('AT-9', { grant: 'G-9' }))
      await settle()
      assert.equal(r.status().state, 'waiting', step)
      const ended = r.account[end]()
      if (signal) assert.equal(signal.aborted, true, 'the look at Google Chat is given up')
      held.yes({ emailAddress: 'mira@harbor.example' })
      await ended
      await settle()
      const what = `${end} at ${step}`
      if (end === 'cancel') {
        assert.deepEqual([r.status().state, r.status().email, why(r)], ['signedIn', 'sam@harbor.example', null], what)
        assert.deepEqual([JSON.parse(r.kept).grant, r.forgotten], ['G-0', ['G-9']], what)
      } else {
        assert.deepEqual([r.status().state, why(r), r.kept, r.marks.size], ['signedOut', null, null, 0], what)
        assert.deepEqual(r.forgotten.toSorted(), ['G-0', 'G-9'], what)
      }
      assert.equal(r.account.status().state, r.status().state)
    }
  }
})

test('Sign out finds the earlier sign-in to forget, whatever else waits to be written', limit, async () => {
  const r = rig({ kept: { clientId: ID, grant: 'G-0' } })
  await r.account.start()
  await r.account.signIn()
  const held = gate()
  r.holdKeep = held.done
  r.asked[0].yes(r.token('AT-9', { grant: 'G-9' }))
  await settle()
  // The old account's address comes now, and waits its turn to be written.
  void r.account.check()
  await settle()
  const out = r.account.signOut()
  held.yes()
  await out
  await settle()
  assert.deepEqual([r.forgotten.toSorted(), r.kept, r.status().state], [['G-0', 'G-9'], null, 'signedOut'])
})

test('a call belongs to the account it began with', limit, async () => {
  const mark = { space: 'spaces/A', time: '2026-12-28T12:00:00Z' }
  // Refused with the old token while the person signs in as somebody else: not tried again with the new one.
  const r = rig({ kept: { clientId: ID, grant: 'G-0' } })
  await r.begin()
  const held = gate()
  r.google = (_, name) => (name === 'setSpaceRead' ? held.done : mira(_, name))
  const marking = assert.rejects(r.account.call('setSpaceRead', mark), { kind: 'cancelled' })
  await r.signIn({ grant: 'G-9' })
  held.no(new ChatError('auth', 'no'))
  await marking
  assert.equal(r.called.filter((c) => c.name === 'setSpaceRead').length, 1)
  assert.deepEqual([r.status().state, why(r)], ['signedIn', null])

  // Signed out while the token is renewed: nothing is sent any more, and the renewal is given up.
  const out = rig({ kept: { clientId: ID, grant: 'G-0' } })
  await out.account.start()
  const renewed = gate()
  out.refresh = () => renewed.done
  const late = assert.rejects(out.account.call('setSpaceRead', mark), { kind: 'cancelled' })
  await settle()
  await out.account.signOut()
  assert.equal(out.refreshSignal.aborted, true)
  renewed.yes(out.token('AT-2'))
  await late
  assert.deepEqual([out.called, out.status().state], [[], 'signedOut'])

  // Signed out while it is on its way: it is given up, and its answer is nobody's.
  const going = rig()
  await going.begin()
  await going.signIn()
  const answer = gate()
  let signal
  going.google = (_, __, s) => ((signal = s), answer.done)
  const read = assert.rejects(going.account.call('spaces', {}), { kind: 'cancelled' })
  await settle()
  await going.account.signOut()
  assert.equal(signal.aborted, true)
  answer.yes({})
  await read
})

test('a look that began before a new sign-in does not stand in for one after it', limit, async () => {
  const r = rig({ kept: { clientId: ID, grant: 'G-0' } })
  await r.account.start()
  const held = gate()
  r.google = (token, name) => (token === 'AT-2' ? held.done : mira(token, name))
  const old = r.account.check()
  await settle()
  await r.signIn({ grant: 'G-9' })
  await r.account.check()
  assert.equal(r.status().email, 'mira@harbor.example')
  held.yes({ emailAddresses: [{ value: 'sam@harbor.example' }] })
  await old
  assert.equal(r.status().email, 'mira@harbor.example')
})

test('a sign-in Google Chat cannot be asked about yet is kept; one that opens nothing is not', limit, async () => {
  for (const [kind, want] of [['apiOff', 'apiOff'], ['refused', 'refused'], ['network', 'network'], ['bad', 'odd']]) {
    const r = rig()
    await r.begin()
    r.google = async () => {
      throw new ChatError(kind, 'no')
    }
    await r.signIn()
    assert.deepEqual([r.status().state, r.status().email, why(r), r.forgotten], ['signedIn', null, want, []], kind)
  }
  for (const [kind, want] of [['auth', 'failed'], ['scope', 'noAccess']]) {
    const r = rig({ kept: { clientId: ID, grant: 'G-0', email: 'sam@harbor.example' } })
    await r.begin()
    r.google = async () => {
      throw new ChatError(kind, 'no')
    }
    await r.signIn()
    assert.deepEqual([r.status().email, why(r), r.forgotten, JSON.parse(r.kept).grant], ['sam@harbor.example', want, ['G-1'], 'G-0'], kind)
  }
})

test('messages that go on do not hide why a sign-in failed; a person who looks again ends it', limit, async () => {
  const r = rig({ kept: { clientId: ID, grant: 'G-0' } })
  await r.begin()
  await r.account.signIn()
  r.asked[0].no('denied')
  await settle()
  await r.account.call('spaces', {})
  assert.equal(why(r), 'denied')
  await r.account.check()
  assert.equal(why(r), null)
})

test('a client Google did not take is told of until the person changes its ID or its secret', limit, async () => {
  const refused = async () => {
    const r = rig({ kept: { clientId: ID, grant: 'G-1' } })
    r.refresh = async () => {
      throw refusal('invalidClient')
    }
    await r.begin()
    assert.equal(why(r), 'wrongClient')
    return r
  }
  const change = async (r, id, secret) => {
    r.values = { clientId: id }
    r.secret = secret
    r.account.settings(r.values)
    await r.account.look()
  }
  const same = await refused()
  await same.account.look()
  assert.equal(why(same), 'wrongClient')
  await change(same, ID, 'GOCSPX-NEW')
  assert.deepEqual([why(same), JSON.parse(same.kept)], [null, { clientId: ID, owner: 'O-1' }])

  const other = await refused()
  await change(other, `9${ID}`, SECRET)
  assert.equal(why(other), null)
  const bad = await refused()
  await change(bad, 'harbor', SECRET)
  assert.equal(why(bad), 'badId')

  // Changed while the plugin was off.
  const off = await refused()
  off.values = { clientId: `9${ID}` }
  const later = off.again()
  await later.begin()
  assert.equal(why(later), null)
  // A locked store says nothing about the secret.
  const locked = await refused()
  locked.secret = SECRET
  locked.noSettings = true
  await locked.account.look()
  assert.deepEqual([why(locked), locked.status().hasClient], ['wrongClient', true])
})

test('every problem has words that say what to do, and leads only to Google’s console', () => {
  for (const w of WHYS) {
    const s = say(w)
    assert.ok(s.title && s.text.length > 15 && ['warn', 'error'].includes(s.tone), w)
    assert.doesNotMatch(`${s.title}${s.text}`, /invalid_|OAuth|token|40\d/i, w)
  }
  for (const p of Object.values(PAGES)) assert.equal(new URL(p.url).origin, 'https://console.cloud.google.com')
  assert.equal(say(null), null)
  assert.equal(say('never heard of').title, say('failed').title)
})

test('whose list it is: one mark while the sign-in lives, another after it ended; none after Sign out', limit, async () => {
  const r = rig()
  assert.equal(r.account.owner, undefined, 'nobody knows yet')
  await r.begin()
  assert.equal(r.account.owner, null)
  await r.signIn()
  assert.deepEqual([r.account.owner, r.account.signedIn], ['O-1', true])
  r.refresh = async () => {
    throw refusal('invalidGrant')
  }
  r.now += 3_600_000
  await r.account.check()
  assert.deepEqual([r.account.owner, r.account.signedIn, why(r)], ['O-1', false, 'ended'])
  const later = r.again()
  later.owners = 1
  await later.begin()
  assert.equal(later.account.owner, 'O-1', 'the list stays until there is a new sign-in')
  await later.signIn({ grant: 'G-2' })
  assert.equal(later.account.owner, 'O-1', 'the same person, by Google’s own number of them')
  await later.signIn({ grant: 'G-3' })
  assert.equal(later.account.owner, 'O-1')

  later.google = mira
  await later.signIn({ grant: 'G-4' })
  assert.equal(later.account.owner, 'O-2', 'another one')
  // Gone at the press, not only once the store has let go of it.
  later.changed = () => (later.seen ??= later.account.owner)
  await later.account.signOut()
  assert.deepEqual([later.seen, later.account.owner], [null, null])

  const shut = rig({ kept: { clientId: ID, grant: 'G-1' } })
  shut.locked = true
  await shut.begin()
  assert.equal(shut.account.owner, undefined)

  // One nobody could ask for is not the same one.
  const unknown = rig({ kept: { clientId: ID, grant: 'G-0', user: 'users/1', email: 'sam@harbor.example', owner: 'O-9' } })
  await unknown.begin()
  unknown.google = async () => {
    throw new ChatError('network', 'no')
  }
  await unknown.signIn()
  assert.equal(unknown.account.owner, 'O-1')
})

test('an answer nobody can use about one conversation is no problem of the account', limit, async () => {
  const r = rig({ kept: { clientId: ID, grant: 'G-1' } })
  await r.begin()
  r.google = async () => {
    throw new ChatError('bad', 'no')
  }
  await assert.rejects(r.account.call('messages', { thread: 'a' }, { alone: true }), { kind: 'bad' })
  assert.equal(why(r), null)
  await assert.rejects(r.account.call('spaces', {}), { kind: 'bad' })
  assert.equal(why(r), 'odd')
})

test('a box left unticked: the sign-in is refused and the box named; without the names of people it stands', limit, async () => {
  for (const [left, box] of [[0, 'View chat and spaces'], [1, 'View messages and reactions'], [2, 'View and modify last read time']]) {
    const r = rig()
    await r.begin()
    await r.signIn({ grantedScopes: ALL.filter((_, i) => i !== left) })
    assert.deepEqual([r.status().state, why(r), r.kept, r.forgotten], ['signedOut', 'noAccess', null, ['G-1']])
    assert.match(r.status().problem.text, new RegExp(`Not ticked: “${box}[^”]*”\\.`))
  }
  const two = rig()
  await two.begin()
  await two.signIn({ grantedScopes: [ALL[1]] })
  assert.match(two.status().problem.text, /“View chat and spaces.*”.* and “See and download/)

  const r = rig()
  await r.begin()
  await r.signIn({ grantedScopes: ALL.slice(0, 3) })
  assert.deepEqual([r.status().state, why(r)], ['signedIn', 'noDirectory'])
  assert.match(r.status().problem.text, /“See and download your organization’s Google Workspace directory”\. Everything else works/)
  const later = r.again()
  await later.begin()
  assert.equal(why(later), 'noDirectory', 'it is still so after a restart')
  await later.signIn({ grant: 'G-2' })
  assert.equal(why(later), null)
})

test('a personal account is told so, by its address or by Google’s words; a refusal of a company is another thing', limit, async () => {
  const as = (email, kind) => async (_, name) => {
    if (name === 'spaces') throw new ChatError(kind, 'no')
    return name === 'me' ? { resourceName: 'people/1', emailAddresses: [{ value: email }] } : {}
  }
  for (const [email, kind, want, state] of [
    ['sam.rivers@gmail.com', 'refused', 'personal', 'signedOut'],
    ['sam.rivers@googlemail.com', 'refused', 'personal', 'signedOut'],
    ['sam@harbor.example', 'personal', 'personal', 'signedOut'],
    ['sam@harbor.example', 'refused', 'refused', 'signedIn'],
  ]) {
    const r = rig()
    await r.begin()
    r.google = as(email, kind)
    await r.signIn()
    assert.deepEqual([r.status().state, why(r)], [state, want], `${email} ${kind}`)
  }
})

test('the People API off is a note: signed in, and gone once it answers', limit, async () => {
  const r = rig()
  await r.begin()
  const all = r.google
  r.google = async (token, name) => {
    if (name === 'me' || name === 'people') throw new ChatError('apiOff', 'no', { api: 'people' })
    return all(token, name)
  }
  await r.signIn()
  assert.deepEqual([r.status().state, why(r), r.account.user], ['signedIn', 'peopleOff', 'users/1'])
  await r.account.call('spaces', {})
  assert.equal(why(r), 'peopleOff')
  r.google = all
  await r.account.check()
  assert.deepEqual([why(r), r.status().email], [null, 'sam@harbor.example'])
})
