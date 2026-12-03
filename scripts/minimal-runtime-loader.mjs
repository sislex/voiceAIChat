import { register } from 'node:module'
// Dev peers use the component runtime of the Core checkout coordinating this stand.
// This changes module resolution only; owner sources and installed packages stay intact.
register('./minimal-runtime-resolve.mjs', import.meta.url)
