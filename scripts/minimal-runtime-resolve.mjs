export function resolve(specifier, context, nextResolve) {
  // A clean owner install can pin a POSIX-only Shared even at Core's version.
  const targets = {
    '@voicechat/shared': '../packages/shared/src/index.ts',
    '@sislexa/component-runtime': '../packages/component-runtime/src/index.ts',
    '@sislexa/component-runtime/cli': '../packages/component-runtime/src/cli.ts'
  }
  return nextResolve(targets[specifier] ? new URL(targets[specifier], import.meta.url).href : specifier, context)
}
