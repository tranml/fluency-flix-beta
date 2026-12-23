// usage: node scripts/srt-to-json.mjs subtitles/34-br-pr-blends-1.srt 34-br-pr-blends-1
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const [file, videoSlug] = process.argv.slice(2)
if (!file || !videoSlug) {
  console.error('Usage: node scripts/srt-to-json.mjs <file.srt> <video-slug>')
  process.exit(1)
}

const output = 'src/data/cues.json'
const seconds = (time) => {
  const [h, m, s] = time.replace(',', '.').split(':').map(Number)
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
    const [start, end] = lines[i].split('-->').map((t) => seconds(t.trim()))
    return [{ videoSlug, start, end, text: lines.slice(i + 1).join(' ').trim() }]
  })

// keep other videos' cues, replace this video's
const old = existsSync(output) ? JSON.parse(readFileSync(output, 'utf8')) : []
const all = [...old.filter((c) => c.videoSlug !== videoSlug), ...cues]
writeFileSync(output, JSON.stringify(all, null, 2) + '\n')
console.log(`Saved ${cues.length} cues for ${videoSlug}`)