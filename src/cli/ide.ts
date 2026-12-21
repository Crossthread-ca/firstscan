// firstscan ide: edit a project on disk. firstscan new: start one.

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { newProjectFiles } from '../engine/tcsave'
import { startIde } from '../ide/server'
import { VERSION } from '../version'

export const IDE_HELP = `firstscan ide [folder] [options]
Edit, run and test the PLC project in a folder. It opens in your browser and saves to the files on disk.

The folder (default: the current one) holds a TwinCAT PLC project (.plcproj) or .st files.
Only what you change is changed in the files, so version control shows the lines you edited.

Options
  --port <n>    port of the page (default 5199, or a free one when that is taken)
  --no-open     do not open the browser, only print the address
`
export const NEW_HELP = `firstscan new <name>
Make a new TwinCAT PLC project: a folder with a .plcproj, a task and a MAIN program.
`

export function newProject(argv: string[]): number {
  if (argv.includes('--help') || argv.includes('-h')) { console.log(NEW_HELP); return 0 }
  const [name, ...rest] = argv
  if (!name || rest.length) { console.error(NEW_HELP); return 2 }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) { console.error('firstscan: a project name has letters, digits and _ only, and starts with a letter'); return 2 }
  const dir = resolve(name)
  if (existsSync(dir) && (!statSync(dir).isDirectory() || readdirSync(dir).length)) { console.error(`firstscan: ${name} exists already and is not an empty folder`); return 1 }
  for (const f of newProjectFiles(name)) {
    const p = join(dir, f.path)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, f.text, { flag: 'wx' })
  }
  console.log(`Made ${name}/${name}.plcproj with a MAIN program and a 10 ms task.\n`)
  console.log(`  firstscan ide ${name}      edit and run it`)
  console.log(`  In TwinCAT: right-click PLC, Add Existing Item, and pick the .plcproj`)
  return 0
}

function openBrowser(url: string) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]]
  try { const p = spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true }); p.on('error', () => {}); p.unref() } catch { /* the address is printed anyway */ }
}

export async function ide(argv: string[]): Promise<number> {
  const args = [...argv]
  const flag = (n: string) => { const i = args.indexOf(n); if (i < 0) return false; args.splice(i, 1); return true }
  if (flag('--help') || flag('-h')) { console.log(IDE_HELP); return 0 }
  const quiet = flag('--no-open')
  let port: number | undefined
  const i = args.indexOf('--port')
  if (i >= 0) { port = +args[i + 1]; args.splice(i, 2); if (!Number.isInteger(port) || port < 1 || port > 65535) { console.error('firstscan: --port must be a number between 1 and 65535'); return 2 } }
  if (args.length > 1 || args[0]?.startsWith('-')) { console.error(`firstscan: unexpected "${args[args.length - 1]}" (see firstscan ide --help)`); return 2 }
  let folder = resolve(args[0] ?? '.')
  if (existsSync(folder) && statSync(folder).isFile()) folder = dirname(folder)
  if (!existsSync(folder)) { console.error(`firstscan: no such folder: ${args[0]}`); return 2 }
  const uiDir = ['../dist-ide', '../../dist-ide'].map(rel => fileURLToPath(new URL(rel, import.meta.url))).find(d => existsSync(d))
  if (!uiDir) { console.error('firstscan: the editor is not built yet. Run: npm run build:ide'); return 1 }
  let server
  try { server = await startIde({ folder, uiDir, port }) } catch (e) {
    const err = e as NodeJS.ErrnoException
    console.error(err.code === 'EADDRINUSE' ? `firstscan: port ${port} is already in use. Pick another one with --port` : `firstscan: ${err.message}`)
    return 1
  }
  console.log(`FirstScan ${VERSION}`)
  console.log(`  Folder   ${relative(process.cwd(), folder) || folder}`)
  console.log(`  Address  ${server.url}`)
  console.log('\nThe address has a key in it: whoever has it can change the files in this folder. It works on this computer only.')
  console.log('Press Ctrl+C to stop.')
  if (!quiet) openBrowser(server.url)
  await new Promise<void>(done => {
    const stop = () => { server.close().then(() => done()) }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
  return 0
}
