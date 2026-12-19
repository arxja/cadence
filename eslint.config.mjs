// @ts-check
import antfu from '@antfu/eslint-config'

export default antfu({
  pnpm: true,
  antislop: true,
  ignores: ['docs/**', 'plan/**'],
})
