export interface StoppableServer {
  close(): Promise<unknown>
  hasDecorator(name: string): boolean
  getDecorator<T>(name: string): T
}

/** Docker kills the container ten seconds after SIGTERM, so the whole stop has to fit in less. */
export const SHUTDOWN_DEADLINE_MS = 8_000

/**
 * Planned stop. Unfinished answers are saved first: closing the server waits for open streams and
 * connections, and Docker used to kill the process before the save at the end of that queue.
 */
export async function stopServer(app: StoppableServer, deadlineMs = SHUTDOWN_DEADLINE_MS, log: (message: string) => void = console.error): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<'deadline'>(resolve => { timer = setTimeout(() => resolve('deadline'), deadlineMs) })
  const stop = async (): Promise<'closed'> => {
    if (app.hasDecorator('saveInterruptedTurns')) {
      try { await app.getDecorator<() => Promise<void>>('saveInterruptedTurns')() }
      catch (error) { log(`[server] unfinished answers were not saved: ${error instanceof Error ? error.message : String(error)}`) }
    }
    await app.close()
    return 'closed'
  }
  try {
    if (await Promise.race([stop(), deadline]) === 'deadline') log(`[server] still closing after ${deadlineMs} ms, exiting`)
  } catch (error) {
    log(`[server] close failed: ${error instanceof Error ? error.message : String(error)}`)
  } finally { clearTimeout(timer) }
}
