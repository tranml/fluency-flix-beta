import library from './data/library.json'

const { categories, playlists, videos, category_playlists, playlist_videos } = library

export { playlists }

export const findVideo = (slug: string) => videos.find((v) => v.slug === slug)

export const allVideos = () => videos

// a playlist plus its videos in order, or undefined if the slug doesn't exist
export function findPlaylist(slug: string) {
  const playlist = playlists.find((p) => p.slug === slug)
  if (!playlist) return undefined

  return {
    ...playlist,
    videos: playlist_videos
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
    playlists: category_playlists
      .filter((row) => row.categorySlug === category.slug)
      .sort((a, b) => a.position - b.position)
      .map((row) => playlists.find((p) => p.slug === row.playlistSlug))
      .filter((p) => p !== undefined),
  }))

  const used = new Set(category_playlists.map((row) => row.playlistSlug))
  const other = playlists.filter((p) => !used.has(p.slug))
  if (other.length) result.push({ slug: 'other', title: 'Other', playlists: other })

  return result
}

// warn about misspelled slugs, which would otherwise be skipped silently
const known = (list: { slug: string }[], slug: string) => list.some((x) => x.slug === slug)

for (const row of playlist_videos)
  if (!known(playlists, row.playlistSlug) || !known(videos, row.videoSlug))
    console.warn('library.json: unknown slug in playlist_videos', row)

for (const row of category_playlists)
  if (!known(categories, row.categorySlug) || !known(playlists, row.playlistSlug))
    console.warn('library.json: unknown slug in category_playlists', row)