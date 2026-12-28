export const PAGE_CHECK_TOOL = 'page_check'
/** Below the default tool timeout of Codex (60 s): a longer check answers «running» and is asked for again. */
export const PAGE_CHECK_WAIT_MS = 45_000
export const PAGE_CHECK_LIMIT = 4_000
export const PAGE_CHECK_TIMEOUT_MS = 6 * 60_000

/** Goes with every request of the turn, so it only names the tool; the rules are in the tool description. */
export const pageCheckHint = 'Страницу после правок проверяй инструментом mcp__kb__page_check, а не браузером сам: это в несколько раз дешевле. ' +
  'Сценарии и навыки самой проверки не загружай: их получит исполнитель.'
export const pageCheckDescription = 'Проверить страницу в браузере после правок. Отдельный исполнитель без беседы и файлов откроет страницу, ' +
  'выполнит проверку и вернёт вывод. В task укажи адрес страницы, что изменилось, начальное состояние, если оно важно, ширину окна и нумерованный список: что сделать и что должно получиться. ' +
  'Если пришло status: running, вызови ещё раз с полученным id. Пока проверка идёт, браузер не трогай. ' +
  'Сам открывай браузер, только если проверка вернула ошибку или нужно увидеть одну деталь.'
