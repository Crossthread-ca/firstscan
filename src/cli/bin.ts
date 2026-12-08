import { cli } from './main'
process.exitCode = cli(process.argv.slice(2), { log: s => console.log(s), color: !!process.stdout.isTTY && !process.env.NO_COLOR })
