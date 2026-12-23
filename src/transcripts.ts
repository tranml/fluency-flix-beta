/// <reference types="vite/client" />

type Cue = { start: number; end: number; text: string }

// bundles every file in the folder, so a new video needs no new import line
const files = import.meta.glob<Cue[]>('./data/transcripts/*.json', {
    eager: true,
    import: 'default',
})

export const findTranscript = (slug: string): Cue[] =>
    files[`./data/transcripts/${slug}.json`] ?? []