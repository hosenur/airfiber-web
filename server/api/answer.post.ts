import { defineHandler } from 'nitro/h3'
import { authenticationError } from '../lib/auth'
import { engine } from '../lib/engine'

export default defineHandler((event) => {
  const authError = authenticationError(event.req)
  if (authError) return authError
  if (!engine.ready) return new Response('SIP line is not registered', { status: 503 })
  engine.action('answer')
  return engine.status
})
