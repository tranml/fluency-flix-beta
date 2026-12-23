import videos from './data/videos.json'
import clips from './data/clips.json'
import playlists from './data/playlists.json'

export { playlists }

// a video plus its clips, or undefined if the slug doesn't exist
export function findVideo(slug: string) {
  const video = videos.find((v) => v.slug === slug)
  if (!video) return undefined

  return {
    ...video,
    clips: clips
      .filter((clip) => clip.videoSlug === slug)
      .sort((a, b) => a.start - b.start),
  }
}

export const allVideos = () => videos.map((v) => findVideo(v.slug)!)