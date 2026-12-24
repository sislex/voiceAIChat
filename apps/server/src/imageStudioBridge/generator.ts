// Генерация и правка изображения для студии картинок: один ход LLM с
// приложенными исходниками, модель РИСУЕТ инструментами (скриптом в sandbox
// workspace-write — без права исполнения CLI не способен создать PNG) и
// показывает результат штатным fenced-блоком image; сервер читает файл.
import sharp from 'sharp'
import type { LlmClient } from '../claude/types.js'
import { IMAGE_HINT, parseImages, type LlmAttachment } from '@voicechat/shared'

import type { ImageStudioGenerator } from '@sislexa/image-studio/image-studio/index'

/** Image Studio input plus the reduced visual copy a chat edit sends to a model without tools. */
type ChatAwareGeneration = Parameters<ImageStudioGenerator>[0] & { chatPreview?: LlmAttachment }

export function llmImageStudioGenerator(opts: {
  client: LlmClient
  userId: string
  model: string
  /** Желаемая рабочая директория рана; исполнитель сам решает, можно ли в неё перейти. */
  cwd?: string
} & ({
  chatSize: { width: number; height: number }
} | {
  readGenerated(path: string): Promise<{ dataBase64: string } | null>
})): (input: ChatAwareGeneration) => Promise<Buffer> {
  return async ({ prompt, source, sourceName, mask, targetSize, references, onCancel, chatPreview }) => {
    const sourcePath = `/studio/${sourceName ?? 'source.png'}`
    const maskPath = '/studio/mask.png'
    const referencePaths = (references ?? []).map((ref, index) => `/studio/reference-${index + 1}-${ref.name}`)
    const attachments: LlmAttachment[] = [
      ...(source ? [{ serverPath: sourcePath, runnerName: sourceName ?? 'source.png', dataBase64: source.toString('base64') }] : []),
      ...(mask ? [{ serverPath: maskPath, runnerName: 'mask.png', dataBase64: mask.toString('base64') }] : []),
      ...(references ?? []).map((ref, index) => ({ serverPath: referencePaths[index]!, runnerName: `reference-${index + 1}-${ref.name}`, dataBase64: ref.data.toString('base64') }))
    ]
    const size = 'chatSize' in opts ? opts.chatSize : undefined
    // Chat edit: the model run has no tools, so the picture travels as a visual input of the request
    // (a reduced JPEG, see `chatInputImages`), and the original pixels are placed by Core, not by the model.
    const chatSource = size && source ? source : undefined
    if (chatSource) attachments.splice(0, attachments.length, ...(chatPreview ? [chatPreview] : []))
    const lines = chatSource && size ? [
      'The attached picture is the original. Change it as the user asks and return just a self-contained SVG, without markdown.',
      `Use width="${size.width}" height="${size.height}" viewBox="0 0 ${size.width} ${size.height}".`,
      `To keep the original pixels (photos, screenshots), put <image href="source" x="0" y="0" width="${size.width}" height="${size.height}"/> first and draw only the changes over it: Core substitutes the original file for "source".`,
      'When the request changes what is already drawn (recolour a shape, remove an object from a simple drawing), redraw the whole picture with basic shapes instead and do not include the original.',
      'Besides that one image element use only basic shapes, paths, groups and text. No other references, CSS, filters, scripts or external resources.',
      prompt
    ] : size ? [
      'Draw the requested illustration. Return just a self-contained SVG, without markdown.',
      `Use width="${size.width}" height="${size.height}" viewBox="0 0 ${size.width} ${size.height}".`,
      'Use only basic shapes, paths, groups and text. No references, CSS, filters, scripts or external resources.',
      prompt
    ] : source && mask && targetSize
      ? [
          `Retouch the attached ${sourcePath} strictly according to the user prompt below.`,
          `${maskPath} marks editable pixels in white; black pixels are context and must remain visually compatible.`,
          `Return exactly one raster image sized ${targetSize.width}×${targetSize.height}. Do not draw the mask, guides, or a service background.`,
          ...(referencePaths.length ? [`Use ${referencePaths.join(', ')} only as visual references.`] : []),
          'Save the result as a separate PNG and expose its absolute path through the standard fenced image block.',
          `User prompt: ${prompt}`,
          IMAGE_HINT
        ]
      : source
      ? [
          `Отредактируй приложенное изображение ${sourcePath} строго по промпту ниже, сохранив его размер и общий стиль, если промпт не требует иного.`,
          'Правь картинку скриптом (например, Python/Pillow или ImageMagick) — сгенерируй и выполни его.',
          'Сохрани результат отдельным PNG в текущей директории и обязательно укажи его абсолютный путь через штатный fenced-блок image.',
          `Промпт пользователя: ${prompt}`,
          IMAGE_HINT
        ]
      : [
          'Нарисуй изображение строго по промпту ниже: напиши и выполни скрипт (например, Python/Pillow или ImageMagick), который его отрисует.',
          ...(referencePaths.length ? [`Приложенные файлы ${referencePaths.join(', ')} — визуальные референсы: повтори их стиль, палитру и настроение, не копируя композицию буквально.`] : []),
          'Сохрани результат отдельным PNG в текущей директории и обязательно укажи его абсолютный путь через штатный fenced-блок image.',
          `Промпт пользователя: ${prompt}`,
          IMAGE_HINT
        ]
    const ask = (text: string) => new Promise<string>((resolve, reject) => {
      let handle: { cancel(): void } | undefined
      let cancelled = false
      // Регистрируем отмену до асинхронного соединения с исполнителем.
      onCancel?.(() => { cancelled = true; handle?.cancel(); reject(new Error('Генерация отменена')) })
      if (cancelled) return
      void Promise.resolve().then(() => opts.client.send({
        userId: opts.userId,
        prompt: text,
        sessionId: null,
        model: opts.model,
        // Рисование требует инструментов; пишем только в workspace (cwd).
        ...(size ? { executionDisabled: true, textOnly: true } : { permissionMode: 'acceptEdits' }),
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
        ...(attachments.length ? { attachments } : {})
      }, { onDelta: async () => {}, onSession: async () => {}, onDone: resolve, onError: reject })).then((started) => {
        handle = started
        if (cancelled) handle.cancel()
      }, reject)
    })
    const fullText = await ask(lines.join('\n'))
    if ('chatSize' in opts) {
      // Chat has no CLI filesystem or execution privileges. Rasterize a bounded, static drawing.
      const drawing = (text: string): string | null => {
        const raw = text.match(/<svg\b[\s\S]*?<\/svg>/)?.[0]
        if (!raw || raw.length > 200_000) return null
        // Only the exact placeholder element may reference anything; it is checked apart from the rest.
        let placed = 0
        const svg = chatSource ? raw.replace(/<image\s+href="source"((?:\s+(?:x|y|width|height|opacity|preserveAspectRatio)="[\w .%-]*")*)\s*\/>/g, (_all, attrs: string) => {
          placed++
          return `<desc data-source="1"${attrs.replace(/\s+(\w+)=/g, ' data-$1=')}/>`
        }) : raw
        if (placed > 1 || /<(?!\/?(?:svg|g|circle|ellipse|path|rect|line|polygon|polyline|text|tspan|title|desc)\b)|href|url\s*\(|style\s*=|&|\\/i.test(svg)) return null
        if (!placed) return svg
        const mime = chatSource![0] === 0xff ? 'image/jpeg' : chatSource![0] === 0x89 ? 'image/png' : chatSource!.subarray(8, 12).toString() === 'WEBP' ? 'image/webp' : 'image/gif'
        const withLink = /xmlns:xlink=/.test(svg) ? svg : svg.replace(/<svg\b/, '<svg xmlns:xlink="http://www.w3.org/1999/xlink"')
        return withLink.replace(/<desc data-source="1"([^>]*)\/>/, (_all, attrs: string) =>
          `<image xlink:href="data:${mime};base64,${chatSource!.toString('base64')}"${attrs.replace(/ data-(\w+)=/g, ' $1=')}/>`)
      }
      let svg = drawing(fullText)
      if (!svg) {
        // The snippet is the only trace of what the model answered instead of a drawing.
        console.warn(`[chat-image] answer without a supported SVG: ${fullText.slice(0, 500)}`)
        // One more attempt: models often add gradients, styles or an explanation the first time.
        svg = drawing(await ask([...lines, 'Your previous answer was rejected. Answer with the <svg>…</svg> element only: allowed tags are svg, g, circle, ellipse, path, rect, line, polygon, polyline, text, tspan, title, desc' + (chatSource ? ' and the single <image href="source" …/> element' : '') + '; no style attributes, gradients, entities or backslashes.'].join('\n')))
      }
      if (!svg) throw Error('Модель не вернула поддерживаемый рисунок.')
      return sharp(Buffer.from(svg), { limitInputPixels: 4096 ** 2, unlimited: Boolean(chatSource) })
        .resize(opts.chatSize.width, opts.chatSize.height, { fit: 'contain' }).png().toBuffer()
    }
    const image = parseImages(fullText).images[0]
    if (!image) {
      // Без сниппета ответа причина «модель не нарисовала» недиагностируема:
      // в проде это единственный след того, что модель ответила на самом деле.
      console.warn(`[image-studio] ответ без image-блока: ${fullText.slice(0, 500)}`)
      throw new Error('AI не вернул файл изображения')
    }
    const file = await opts.readGenerated(image.path)
    if (!file?.dataBase64) throw new Error('Файл результата AI не найден')
    return Buffer.from(file.dataBase64, 'base64')
  }
}
