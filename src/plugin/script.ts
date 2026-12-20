'use strict'
const server = require('server')
const { engine } = require('./lib/engine')
const { routes } = require('./lib/api')
let service: import('./lib/host').Service | undefined

function load(): void {
  const current = engine(server, __storageDir__)
  service = current
  routes(server, current)
  server.cron('@every 1s', async () => {
    try {
      await current.tick()
    } catch (_) {
      console.error('PatchKit: 调度异常，请检查宿主 RPC 和存储目录')
    }
  })
}

function unload(): void {
  if (service) service.stop()
}
