import { cli } from './main'

const argv = process.argv.slice(2)
if (argv[0] === 'gateway') {
  // loaded on demand: the other commands do not need the server
  import('./gateway').then(m => m.gateway(argv.slice(1))).then(code => { process.exitCode = code })
} else if (argv[0] === 'ide' || argv[0] === 'new') {
  import('./ide').then(m => (argv[0] === 'ide' ? m.ide(argv.slice(1)) : m.newProject(argv.slice(1)))).then(code => { process.exitCode = code })
} else if (argv[0] === 'sysml') {
  import('./sysml').then(m => { process.exitCode = m.sysml(argv.slice(1), { log: s => console.log(s), color: !!process.stdout.isTTY && !process.env.NO_COLOR }) })
} else {
  process.exitCode = cli(argv, { log: s => console.log(s), color: !!process.stdout.isTTY && !process.env.NO_COLOR })
}
