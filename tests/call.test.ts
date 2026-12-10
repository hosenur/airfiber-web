import { expect, test } from 'bun:test'
import { CallSession } from '../server/lib/call'

test('the microphone is forwarded only after a call connects and until hangup starts', () => {
  const session = new CallSession()
  expect(session.matches(null)).toBe(false)
  for (const state of ['dialing', 'ringing']) {
    session.update(state)
    expect(session.allowsMicrophone(state)).toBe(false)
  }

  session.update('active')
  expect(session.allowsMicrophone('active')).toBe(true)
  session.ending = true
  expect(session.allowsMicrophone('active')).toBe(false)
})

test('a delayed offer cannot attach to a later call', () => {
  const session = new CallSession()
  session.update('ringing')
  const first = session.id
  session.update('active')
  expect(session.matches(first)).toBe(true)
  session.update('idle')
  expect(session.matches(first)).toBe(false)

  session.update('ringing')
  expect(session.matches(first)).toBe(false)
  expect(session.matches(session.id)).toBe(true)
})
