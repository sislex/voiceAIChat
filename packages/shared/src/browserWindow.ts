/** Core REST/WS preparation state; no runner credentials are exposed to clients. */
export interface BrowserWindowPreparing {
  status: 'preparing'
  machineId: string
  machineName: string
  phase: 'download' | 'dependencies' | 'browser' | 'starting'
  percent: number
}
export type BrowserWindowStatus = BrowserWindowPreparing
  | { status: 'ready'; machineId: string; machineName: string; phase: 'ready'; percent: 100 }
  | { status: 'error'; machineId: string; machineName: string; phase: 'error'; percent: number; message: string }
/** GET /api/browser/window-status; unknown owned machines have no preparation yet. */
export type BrowserWindowStatusResponse = BrowserWindowStatus | { status: 'idle'; machineId: string }
export type BrowserWindowStatusFrame = { t: 'browser.window.status' } & BrowserWindowStatus
