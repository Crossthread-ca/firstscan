// firstscan gateway: start the gateway server.

import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Gateway, SimDevice, VERSION } from '../gateway/core'
import { demoGateway } from '../gateway/demo'
import { startServer } from '../gateway/server'
import { loadProjects } from './main'

export const GATEWAY_HELP = `firstscan gateway [options]
Start the FirstScan Gateway: a web interface with live tags, trends and alarms.

Without --project or --ads it runs a demo: a simulated pump station controlled by real PLC code.

Devices
  --project <path>      run this Structured Text project as a simulated PLC instead of the demo
  --ads <host[:port]>   read a Beckhoff controller over ADS (port 48898 unless given)
  --ads-net-id <id>     AMS Net ID of that controller, for example 192.168.1.20.1.1 (needed with --ads)
  --ads-port <n>        ADS port of its PLC runtime (default 851)
  --ads-local-net-id <id>  the AMS Net ID this computer uses; the controller needs a route for it
                        (default: this computer's address followed by .1.1)
  --ads-name <name>     what to call the controller in the gateway
  --serve-ads [port]    let the simulated PLC answer on ADS (default port 48898), so HMIs and
                        other software can connect to it as if it were a TwinCAT runtime

Options
  --port <n>        port of the web interface (default 8088)
  --host <address>  address to listen on (default 127.0.0.1: this computer only;
                    use 0.0.0.0 to let other computers on the network connect)
  --data <folder>   where accounts, settings and history are kept (default ./firstscan-data)
  --open            let people look without signing in; changing anything still needs an account
`

export async function gateway(argv: string[]): Promise<number> {
  const args = [...argv]
  const flag = (n: string) => { const i = args.indexOf(n); if (i < 0) return false; args.splice(i, 1); return true }
  const opt = (n: string) => { const i = args.indexOf(n); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v }
  if (flag('--help') || flag('-h')) { console.log(GATEWAY_HELP); return 0 }
  const port = +(opt('--port') ?? 8088), host = opt('--host') ?? '127.0.0.1'
  const dataDir = resolve(opt('--data') ?? 'firstscan-data')
  const project = opt('--project')
  const open = flag('--open')
  const ads = opt('--ads'), adsNetId = opt('--ads-net-id'), adsPort = opt('--ads-port'), adsLocal = opt('--ads-local-net-id'), adsName = opt('--ads-name')
  let serveAds: number | null = null
  {
    const i = args.indexOf('--serve-ads')
    if (i >= 0) { const v = args[i + 1]; if (v && /^\d+$/.test(v)) { serveAds = +v; args.splice(i, 2) } else { serveAds = 48898; args.splice(i, 1) } }
  }
  if (ads && !adsNetId) { console.error('firstscan: --ads also needs --ads-net-id, the AMS Net ID of the controller (six numbers, like 192.168.1.20.1.1)'); return 2 }
  if (args.length) { console.error(`firstscan: unexpected "${args[0]}" (see firstscan gateway --help)`); return 2 }
  if (!Number.isInteger(port) || port < 1 || port > 65535) { console.error('firstscan: --port must be a number between 1 and 65535'); return 2 }

  let gw: Gateway
  if (project) {
    const p = loadProjects(project)[0]
    if (!p || !p.files.length) { console.error(`firstscan: no Structured Text files found in ${project}`); return 2 }
    const id = p.name.replace(/[^A-Za-z0-9_-]/g, '_') || 'PLC'
    const dev = new SimDevice({ id, name: `${p.name} (simulated)`, files: p.files.map(f => ({ name: f.name + '.st', text: f.text })) })
    gw = new Gateway()
    gw.addDevice(dev)
    const info = dev.info()
    if (info.status === 'fault') console.log(`Warning: ${info.detail}`)
  } else if (ads) gw = new Gateway()   // a real controller only: no demo plant next to it
  else gw = demoGateway()
  if (ads && adsNetId) {
    const [h, p] = ads.split(':')
    try {
      const { AdsDevice } = await import('../gateway/ads/client')
      gw.addDevice(new AdsDevice({ id: (adsName ?? 'PLC1').replace(/[^A-Za-z0-9_-]/g, '_') || 'PLC1', name: adsName, host: h, port: p ? +p : undefined, targetNetId: adsNetId, targetPort: adsPort ? +adsPort : undefined, localNetId: adsLocal }))
    } catch (e) { console.error(`firstscan: ${(e as Error).message}`); return 2 }
  }

  // this file may sit in dist-cli/ or one level deeper, depending on how it was bundled
  const uiDir = ['../dist-gateway', '../../dist-gateway'].map(rel => fileURLToPath(new URL(rel, import.meta.url))).find(d => existsSync(d))
    ?? fileURLToPath(new URL('../dist-gateway', import.meta.url))
  if (!existsSync(uiDir)) console.log('Warning: the web interface is not built yet. Run: npm run build:gateway')
  let server
  try {
    server = await startServer({ gateway: gw, dataDir, uiDir, port, host, open, log: l => console.log(l) })
  } catch (e) {
    const err = e as NodeJS.ErrnoException
    console.error(err.code === 'EADDRINUSE' ? `firstscan: port ${port} is already in use. Pick another one with --port` : `firstscan: ${err.message}`)
    return 1
  }
  let adsServer: { port: number; close(): Promise<void> } | null = null
  if (serveAds !== null) {
    const sim = [...gw.devices.values()].find(d => d instanceof SimDevice) as SimDevice | undefined
    if (!sim) console.log('Warning: --serve-ads needs a simulated PLC, and this gateway has none.')
    else {
      try {
        const { startAdsServer } = await import('../gateway/ads/server')
        adsServer = await startAdsServer({ device: sim, port: serveAds, host, log: l => console.log(l) })
      } catch (e) {
        const err = e as NodeJS.ErrnoException
        console.log(`Warning: the ADS server did not start: ${err.code === 'EADDRINUSE' ? `port ${serveAds} is in use (a TwinCAT router on this computer uses 48898; pick another port after --serve-ads)` : err.message}`)
      }
    }
  }
  const shown = host === '0.0.0.0' || host === '::' ? 'localhost' : host
  console.log(`FirstScan Gateway ${VERSION}`)
  console.log(`  Web interface   http://${shown}:${server.port}/`)
  console.log(`  Data folder     ${dataDir}`)
  console.log(`  Devices         ${[...gw.devices.values()].map(d => d.info().name).join(', ')}`)
  if (adsServer) console.log(`  ADS server      ${shown}:${adsServer.port}, AMS Net ID 127.0.0.1.1.1, port 851 (no sign-in: ADS has none)`)
  if (host === '127.0.0.1') console.log('  Reachable from this computer only. Start with --host 0.0.0.0 to open it to the network.')
  if (server.firstPassword) {
    console.log('')
    console.log('  First start: an administrator account was created.')
    console.log(`    name      admin`)
    console.log(`    password  ${server.firstPassword}`)
    console.log('  It is shown only this once. Change it under Users after signing in.')
  }
  console.log('\nPress Ctrl+C to stop.')
  await new Promise<void>(done => {
    const stop = () => { console.log('\nSaving and stopping…'); Promise.all([server.close(), adsServer?.close()]).then(() => done()) }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
  return 0
}
