/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest'
import library from '../src/data/library.json'

type Cue = { start: number; end: number; text: string }

const transcripts = import.meta.glob<Cue[]>('../src/data/transcripts/*.json', { eager: true, import: 'default' })

const { categories, playlists, videos, category_playlists, playlist_videos } = library
const clips = videos.flatMap((v) => v.clips)
const slugs = (list: { slug: string }[]) => list.map((x) => x.slug)

// Each check collects the bad entries, so a failure prints exactly what to fix
describe('library.json', () => {
  it.each([
    ['category slugs', slugs(categories)],
    ['playlist slugs', slugs(playlists)],
    ['video slugs', slugs(videos)],
    ['video ids', videos.map((v) => v.id)],
    ['clip ids', clips.map((c) => c.id)],
  ])('has unique %s', (_name, values: (string | number)[]) => {
    expect(values.filter((v, i) => values.indexOf(v) !== i)).toEqual([])
  })

  it('has a title and an https file URL for every video', () => {
    expect(videos.filter((v) => !v.title || !v.fileUrl.startsWith('https://'))).toEqual([])
  })

  it('has valid clips', () => {
    const bad = videos.flatMap((v) =>
      v.clips.filter((c) => c.videoSlug !== v.slug || !c.title || c.start < 0 || c.end <= c.start),
    )
    expect(bad).toEqual([])
  })

  it('links categories to existing playlists, with a position', () => {
    const bad = category_playlists.filter(
      (row) =>
        !slugs(categories).includes(row.categorySlug ?? '') ||
        !slugs(playlists).includes(row.playlistSlug ?? '') ||
        typeof row.position !== 'number',
    )
    expect(bad).toEqual([])
  })

  it('links playlists to existing videos, with a position', () => {
    const bad = playlist_videos.filter(
      (row) =>
        !slugs(playlists).includes(row.playlistSlug) ||
        !slugs(videos).includes(row.videoSlug) ||
        typeof row.position !== 'number',
    )
    expect(bad).toEqual([])
  })
})

describe('transcripts', () => {
  it('exist for every video', () => {
    expect(slugs(videos).filter((slug) => !transcripts[`../src/data/transcripts/${slug}.json`])).toEqual([])
  })

  it.each(Object.entries(transcripts))('%s has valid cues in order', (_path, cues) => {
    expect(cues.length).toBeGreaterThan(0)
    expect(cues.filter((c, i) => !c.text || c.end <= c.start || (i > 0 && c.start < cues[i - 1].start))).toEqual([])
  })
})
