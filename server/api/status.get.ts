import { defineHandler } from 'nitro/h3'
import { engine } from '../lib/engine'
import { tabTokenHeader } from '../lib/call'

export default defineHandler((event) => {
  event.res.headers.set('Cache-Control', 'no-store')
  return engine.statusFor(event.req.headers.get(tabTokenHeader))
})
