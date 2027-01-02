type WebPage = { offset?: number; maxChars?: number }
type WebBody =
  | { json?: unknown; form?: never; text?: never }
  | { form: Record<string, string>; json?: never; text?: never }
  | { text: string; json?: never; form?: never }

/** Web MCP input. Reading a saved response must never repeat the HTTP operation. */
export type WebRequest = WebPage & (
  | ({ url: string; headers?: Record<string, string>; query?: Record<string, string>
       timeoutMs?: number; responseId?: never } & (
    | { method?: 'GET' | 'HEAD'; json?: never; form?: never; text?: never }
    | ({ method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'; offset?: never } & WebBody)
  ))
  | { responseId: string; method?: never; url?: never; headers?: never; query?: never
      timeoutMs?: never; json?: never; form?: never; text?: never }
)
