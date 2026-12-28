/** What a clean page check must know about the open preview: the proxy address hides which stand it is. */
export function previewFact(result: unknown, standOf: (page: string) => string | undefined): { fact: string } | undefined {
  const page = (result as { page?: { url?: unknown } | null } | undefined)?.page?.url
  if (typeof page !== 'string') return
  const stand = standOf(page)
  if (!stand) return
  return { fact: `Сейчас в превью открыт стенд ${stand}: адрес ${page} — его прокси, это та же страница. ` +
    'Переходи внутри стенда по пути («/#/chat»), адреса и порты не сравнивай, environment не вызывай.' }
}
