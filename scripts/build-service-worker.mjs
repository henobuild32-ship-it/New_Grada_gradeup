import {build} from 'esbuild'
import {readFileSync} from 'node:fs'
const revision=readFileSync('.next/BUILD_ID','utf8').trim()
await build({entryPoints:['src/app/sw.ts'],bundle:true,platform:'browser',format:'iife',minify:true,target:'es2020',
 define:{'process.env.NODE_ENV':'"production"','self.__SW_MANIFEST':JSON.stringify(['/offline','/logo-gradeup.png','/logo-gradeup-mark.png'].map(url=>({url,revision})))},
 outfile:'public/sw.js'})
