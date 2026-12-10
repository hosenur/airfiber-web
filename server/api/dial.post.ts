import { defineHandler } from 'nitro/h3'
import { engine } from '../lib/engine'
import { tabTokenHeader } from '../lib/call'

export default defineHandler(async (event) => {
  const body = await event.req.json().catch(() => null) as { number?: unknown } | null
  if (!body || typeof body.number !== 'string' || !/^\+?[0-9\s()-]{7,24}$/.test(body.number))
    return new Response('Enter a valid phone number', { status: 400 })
  if (!engine.ready) return new Response('SIP line is not registered', { status: 503 })
  try { return await engine.action('dial', { number: body.number, token: event.req.headers.get(tabTokenHeader) }) }
  catch (error) { return new Response((error as Error).message, { status: 409 }) }
})
