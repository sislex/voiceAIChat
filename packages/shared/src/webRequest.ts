/** Web MCP input. Reading a saved response must never repeat the HTTP operation. */
export type WebRequest =
  | { method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
      url: string; headers?: Record<string, string>; body?: string; responseId?: never }
  | { responseId: string; offset?: number; limit?: number; method?: never; url?: never; headers?: never; body?: never }
