// usage: node scripts/srt-to-json.mjs subtitles/34-br-pr-blends-1.srt
// The .srt file name is used as the video slug.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, extname } from 'node:path'

const [file, slug = file && basename(file, extname(file))] = process.argv.slice(2)
if (!file) {
  console.error('Usage: node scripts/srt-to-json.mjs <file.srt> [video-slug]')
  process.exit(1)
}

const seconds = (time) => {
  const [h, m, s] = time.trim().replace(',', '.').split(':').map(Number)
  return Math.round((h * 3600 + m * 60 + s) * 1000) / 1000
}

const cues = readFileSync(file, 'utf8')
  .replace(/^\uFEFF/, '')
  .replace(/\r/g, '')
  .trim()
  .split(/\n\s*\n/)
  .flatMap((block) => {
    const lines = block.split('\n')
    const i = lines.findIndex((line) => line.includes('-->'))
    if (i === -1) return []
    const [start, end] = lines[i].split('-->').map(seconds)
    return [{ start, end, text: lines.slice(i + 1).join(' ').trim() }]
  })

const output = `src/data/transcripts/${slug}.json`
mkdirSync('src/data/transcripts', { recursive: true })
writeFileSync(output, JSON.stringify(cues, null, 2) + '\n')
console.log(`Saved ${cues.length} cues to ${output}`)