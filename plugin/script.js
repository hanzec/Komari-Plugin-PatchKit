'use strict'
const server = require('server')
const { engine } = require('./lib/engine')
const { routes } = require('./lib/api')
let service

function load() {
  service = engine(server, __storageDir__)
  routes(server, service)
  server.cron('@every 1s', async () => {
    try {
      await service.tick()
    } catch (_) {
      console.error('PatchKit: 调度异常，请检查宿主 RPC 和存储目录')
    }
  })
}

function unload() {
  if (service) service.stop()
}
