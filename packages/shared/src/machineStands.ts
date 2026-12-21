/** Resolve paths, ports and permissions anew on every use. */
export interface MachineStandBinding {
  machineId: string
  stand: string
  folder: string
}

export const MACHINE_STAND_HINT = 'Если пользователь говорит, что стенд запущен на машине X, вызови machine_stands, уточни стенд, если их несколько, затем stand_attach. Используй stand_conversations и stand_conversation_read для бесед, make_stands и stand_sync_dev для копий, stand_control для управления. Файлы и команды — через remote:* на этой машине в папках стенда. Не выводи секреты.'

export const STAND_ACTIONS = ['start', 'stop', 'restart', 'status'] as const
export const STAND_CHAT_PATH = '/internal/stand/conversations'
export const MACHINE_STAND_POLICY = {
  machine_stands: 'read',
  stand_attach: 'act',
  stand_detach: 'act',
  stand_conversations: 'read',
  stand_conversation_read: 'read',
  stand_control: 'act',
  make_stands: 'read',
  stand_sync_dev: 'act'
} as const

export interface MachineStand {
  name: string
  folder: string
  uiPort: number | null
  corePort: number | null
  uiAlive: boolean
  coreAlive: boolean
  repositories: Array<{
    path: string
    branch: string
    dirty: number
    aheadOfDev: number | null
    behindDev: number | null
  }>
}
