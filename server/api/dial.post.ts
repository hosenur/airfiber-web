import { defineHandler } from 'nitro/h3'
import { authenticationError } from '../lib/auth'
import { engine } from '../lib/engine'

export default defineHandler(async (event) => {
  const authError = authenticationError(event.req)
  if (authError) return authError
  const body = await event.req.json().catch(() => null) as { number?: unknown } | null
  if (!body || typeof body.number !== 'string' || !/^\+?[0-9\s()-]{7,24}$/.test(body.number))
    return new Response('Enter a valid phone number', { status: 400 })
  if (!engine.ready) return new Response('SIP line is not registered', { status: 503 })
  engine.action('dial', body.number)
  return engine.status
})
