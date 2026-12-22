/** Keep adjacent words together. Leave closing punctuation on the previous phrase. */
export function splitSpeechLanguages(text: string): string[] {
 const parts: string[] = []
 let start = 0, end = 0
 let latin: boolean | undefined
 for (const word of text.matchAll(/[A-Za-z]+|[А-Яа-яЁё]+/g)) {
  const next = /^[A-Za-z]/.test(word[0])
  if (latin !== undefined && next !== latin) {
   const gap = text.slice(end, word.index!)
   const opening = gap.match(/[(«“\[]+\s*$/)
   const cut = word.index! - (opening?.[0].length ?? 0)
   parts.push(text.slice(start, cut).trim())
   start = cut
   // Bound the number of synthesis jobs for pathological alternating input.
   if (parts.length === 63) break
  }
  end = word.index! + word[0].length
  latin = next
 }
 parts.push(text.slice(start).trim())
 return parts.filter(Boolean)
}
