/** Private GitHub release distribution for authenticated Core users. */
export const MAKE_DESKTOP_PLATFORMS = ['mac-arm64', 'mac-x64', 'win-x64', 'win-arm64', 'linux-x64-appimage', 'linux-x64-deb'] as const
export type MakeDesktopPlatform = typeof MAKE_DESKTOP_PLATFORMS[number]
export interface MakeDesktopRelease {
  version: string
  publishedAt: string
  assets: { platform: MakeDesktopPlatform; name: string; size: number; sha256: string }[]
}
export const MAKE_DESKTOP_API = '/api/make-desktop'
