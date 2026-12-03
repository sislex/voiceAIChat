export function resolve(specifier, context, nextResolve) {
  const targets = {
    '@sislexa/component-runtime': '../packages/component-runtime/src/index.ts',
    '@sislexa/component-runtime/cli': '../packages/component-runtime/src/cli.ts'
  }
  return nextResolve(targets[specifier] ? new URL(targets[specifier], import.meta.url).href : specifier, context)
}
