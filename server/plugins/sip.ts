import { defineNitroPlugin } from 'nitro/runtime'
import { engine } from '../lib/engine'

export default defineNitroPlugin((nitro) => {
  engine.start()
  nitro.hooks.hook('close', () => engine.stop())
})
