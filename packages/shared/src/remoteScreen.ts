export const REMOTE_SCREEN_MODES = ['off', 'browser', 'view', 'control'] as const
export type RemoteScreenMode = typeof REMOTE_SCREEN_MODES[number]
export const REMOTE_SCREEN_NOTICE = 'Sislexa видит экран/браузер'
/** The agent must display this system notification while access is enabled, including on reconnect. */
export function screenNotice(policy?: { remoteScreen?: RemoteScreenMode }) {
  return policy?.remoteScreen && policy.remoteScreen !== 'off' ? { remoteScreenNotice: REMOTE_SCREEN_NOTICE } as const : {}
}
export type ScreenPermission = 'granted' | 'missing' | 'unsupported'
export type ScreenDisplay = import('@sislexa/agent-contracts').ScreenDisplay
export interface ScreenCapabilities {
  screens?: ScreenDisplay[]
  os: string
  capture: ScreenPermission
  input: ScreenPermission
  hints: { permission: string; text: string; settingsUrl?: string }[]
}
export interface ScreenImage {
  mimeType: 'image/jpeg' | 'image/png'
  data: string
  width: number
  height: number
}
export interface ScreenInput {
  type: 'move' | 'click' | 'down' | 'up' | 'scroll' | 'key' | 'text'
  x?: number
  y?: number
  button?: 'left' | 'middle' | 'right'
  dx?: number
  dy?: number
  key?: string
  text?: string
}
type Session = { sessionId: string }
type Capture = { format: 'jpeg' | 'png'; quality?: number }
type Done = { ok: true }
type ScreenAXNode = ({ nodeId: string; role?: string } | { nodeId?: string; role: string }) & {
  name?: string; value?: string; childIds?: string[]; depth?: number
}
export interface RemoteScreenRpc {
  'browser.open': [{ url?: string; headless?: false }, Session]
  'browser.navigate': [Session & { url: string }, Done]
  'browser.screenshot': [Session & Capture, ScreenImage]
  'browser.click': [Session & ({ x: number; y: number; selector?: never } | { selector: string; x?: never; y?: never }), Done]
  'browser.type': [Session & { text: string }, Done]
  'browser.key': [Session & { key: string }, Done]
  'browser.axtree': [Session, {
    nodes: ScreenAXNode[]
    truncated?: boolean
  }]
  'browser.close': [Session, Done]
  'screen.capabilities': [Record<never, never>, ScreenCapabilities]
  'screen.capture': [Capture & { maxWidth?: number; screenId?: string }, ScreenImage]
  'screen.input': [ScreenInput, Done]
}
export type RemoteScreenMethod = keyof RemoteScreenRpc
export type RemoteScreenCommand = {
  [K in RemoteScreenMethod]: { t: K } & RemoteScreenRpc[K][0]
}[RemoteScreenMethod]
export type RemoteScreenRequest = RemoteScreenCommand & { requestId: string }
export type RemoteScreenResult = RemoteScreenRpc[RemoteScreenMethod][1]
export type RemoteScreenResponse = { requestId: string } & (
  | { t: 'remoteScreen.result'; result: RemoteScreenResult }
  | { t: 'remoteScreen.error'; code: string }
)
export function allowsRemoteScreen(mode: RemoteScreenMode | undefined, method: RemoteScreenMethod): boolean {
  if (method.startsWith('browser.')) return mode === 'browser' || mode === 'view' || mode === 'control'
  return mode === 'control' || (mode === 'view' && method !== 'screen.input')
}
