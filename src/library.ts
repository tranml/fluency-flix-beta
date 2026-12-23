import videos from './data/videos.json'
import clips from './data/clips.json'
import playlists from './data/playlists.json'
import playlistVideos from './data/playlist_videos.json'
import categories from './data/categories.json'
import categoryPlaylists from './data/category_playlists.json'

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

// a playlist plus its videos in order, or undefined if the slug doesn't exist
export function findPlaylist(slug: string) {
  const playlist = playlists.find((p) => p.slug === slug)
  if (!playlist) return undefined

  return {
    ...playlist,
    videos: playlistVideos
      .filter((row) => row.playlistSlug === slug)
      .sort((a, b) => a.position - b.position)
      .map((row) => findVideo(row.videoSlug))
      .filter((v) => v !== undefined),
  }
}

// each category with its playlists; playlists without one go under "Other"
export function allCategories() {
  const result = categories.map((category) => ({
    ...category,
    playlists: categoryPlaylists
      .filter((row) => row.categorySlug === category.slug)
      .sort((a, b) => a.position - b.position)
      .map((row) => playlists.find((p) => p.slug === row.playlistSlug))
      .filter((p) => p !== undefined),
  }))

  const used = new Set(categoryPlaylists.map((row) => row.playlistSlug))
  const other = playlists.filter((p) => !used.has(p.slug))
  if (other.length) result.push({ slug: 'other', title: 'Other', playlists: other })

  return result
}