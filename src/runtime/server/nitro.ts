import type { Result } from 'html-validate'
import { useChecker, getValidator, isIgnored } from '../validator'
// @ts-expect-error virtual module
import config from '#html-validator-config'

interface NitroRenderResponse {
  body?: unknown
  headers?: Record<string, string | string[] | number | undefined>
}

interface NitroV2App {
  hooks: {
    hook: (name: 'render:response', fn: (response: Partial<NitroRenderResponse>, context: { event: { path: string } }) => void | Promise<void>) => void
    callHook: (name: 'html-validator:check', result: { valid: boolean, results: Result[] }, response: Partial<NitroRenderResponse>, context: { event: { path: string } }) => Promise<void>
  }
}

export default function (nitro: NitroV2App) {
  const validator = getValidator(config.options)
  const { checkHTML } = useChecker(validator, config.usePrettier, config.logLevel)

  nitro.hooks.hook('render:response', async (response, { event }) => {
    const contentType = response.headers?.['Content-Type'] || response.headers?.['content-type']
    if (typeof response.body === 'string' && typeof contentType === 'string' && contentType.includes('html') && !isIgnored(event.path, config.ignore)) {
      // Block the response only if it's not hookable
      const promise = checkHTML(event.path, response.body)
      if (config.hookable) {
        await nitro.hooks.callHook('html-validator:check', await promise, response, { event })
      }
    }
  })
}
