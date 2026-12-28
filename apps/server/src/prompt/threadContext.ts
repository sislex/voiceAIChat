import { instructionContextId, skillText, type ModeCapabilities, type TurnRequestInfo } from '@voicechat/shared'
import { sourceRevision } from '../llm/catalogSize.js'
import type { RequestPart } from './requestOrder.js'

type Stamp = Pick<NonNullable<TurnRequestInfo['contextManifest']>[number], 'title' | 'itemIds'>
const keyOf = (block: Stamp) => JSON.stringify(block.itemIds)
const isRule = (id: string) => id.startsWith('instruction-') && !/^instruction-mode-(catalog$|skill-|scenario-)/.test(id)

function reusable(block: Stamp, required: ReadonlySet<string>) {
  return block.itemIds.every(id => !required.has(id) &&
    !/^instruction-(operator-mode|make-ui-qa|mode-instruction-(secrets|limits|browser|confirmations))$/.test(id) &&
    (id.startsWith('instruction-') || id === 'personalization' || id === 'make-context')) &&
    !/safety|security|untrusted|безопасност|недоверенн/i.test(block.title + ' ' + block.itemIds.join(' '))
}

/** Work only with compiler spans. User text may contain identical instructions. */
export function threadPrompt(input: {
  prompt: string; parts: RequestPart[]; previous?: TurnRequestInfo; required: ReadonlySet<string>
  capabilities?: ModeCapabilities; files?: string | null
}) {
  const { previous, required, capabilities, files } = input
  const old = new Map(previous?.contextManifest?.map(block => [keyOf(block), block]))
  const skills = new Map(Object.entries(previous?.threadContext?.skills ?? {}))
  const delivery: NonNullable<TurnRequestInfo['contextDelivery']> = []
  const parts: RequestPart[] = []
  const fileRevision = files?.startsWith('## Файлы проекта Make') ? sourceRevision(files) : undefined
  let prompt = ''
  let cursor = 0
  let scenarioSkills: string[] | undefined
  for (const part of [...input.parts].sort((a, b) => a.offset - b.offset)) {
    const { block, offset } = part
    let text = part.text
    if (block) {
      const id = block.itemIds[0]!
      const prior = old.get(keyOf(block))
      old.delete(keyOf(block))
      let skip = !!block.revision && prior?.revision === block.revision && reusable(block, required)
      if (id.startsWith('instruction-mode-skill-')) {
        const revision = sourceRevision(text)
        skip = !!block.revision && skills.get(id) === revision && reusable(block, required)
        skills.set(id, revision)
      }
      const scenario = capabilities?.scenarios.find(item => instructionContextId('mode-scenario-' + item.id) === id)
      if (scenario && capabilities) {
        // scenarioText appends skills in capability order, separated by a newline.
        const embedded = capabilities.skills.filter(skill => scenario.skills.includes(skill.id))
        const suffix = embedded.map(skill => '\n' + skillText(skill)).join('').trimEnd()
        if (suffix && text.endsWith(suffix)) {
          scenarioSkills = []
          text = text.slice(0, -suffix.length)
          for (const skill of embedded) {
            const skillId = instructionContextId('mode-skill-' + skill.id)
            const body = skillText(skill)
            const revision = sourceRevision(body.trim())
            const seen = skills.get(skillId) === revision
            if (!seen) {
              skip = false
              scenarioSkills.push(skill.id)
              text += '\n' + body
            }
            skills.set(skillId, revision)
            delivery.push({ itemIds: [skillId], title: skill.title, status: seen ? 'inThread' : 'sent' })
          }
          text = text.trimEnd()
        }
      }
      delivery.push({ itemIds: block.itemIds, title: block.title, status: skip ? 'inThread' : 'sent' })
      if (skip) text = ''
    } else if (fileRevision && part.group === 'environment' && text === files) {
      const skip = previous?.threadContext?.files === fileRevision
      delivery.push({ itemIds: ['make-files'], title: 'Файлы проекта Make', status: skip ? 'inThread' : 'sent' })
      if (skip) text = ''
    }
    const start = !text && input.prompt.slice(offset - 2, offset) === '\n\n' ? offset - 2 : offset
    prompt += input.prompt.slice(cursor, start)
    if (text) parts.push({ ...part, text, offset: prompt.length })
    prompt += text
    cursor = offset + part.text.length
  }
  prompt += input.prompt.slice(cursor)
  for (const { itemIds, title } of old.values()) {
    if (!itemIds.some(isRule)) continue
    delivery.push({ itemIds, title, status: 'revoked' })
    prompt += '\n\nОтменена прежняя инструкция ' + JSON.stringify(title) + ' (' + itemIds.join(', ') + '). Больше её не применяй.'
  }
  return { prompt, parts, scenarioSkills, delivery, skills, fileRevision }
}
