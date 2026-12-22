import { fileURLToPath, pathToFileURL } from 'node:url'
import { colors } from 'consola/utils'
import { isWindows } from 'std-env'
import { genArrayFromRaw, genObjectFromRawEntries } from 'knitwork'

import { addRendererPlugin, addTypeTemplate, createResolver, defineNuxtModule, getNitroVersion, logger, resolvePath } from '@nuxt/kit'
import { DEFAULTS, NuxtRedirectHtmlRegex } from './config'
import type { ModuleOptions } from './config'

export type { ModuleOptions }

export default defineNuxtModule<ModuleOptions>({
  meta: {
    name: '@nuxtjs/html-validator',
    configKey: 'htmlValidator',
    compatibility: {
      nuxt: '>=3.0.0-rc.7',
    },
  },
  defaults: nuxt => ({
    ...DEFAULTS,
    logLevel: nuxt.options.dev ? 'verbose' : 'warning',
  }),
  async setup(moduleOptions, nuxt) {
    const resolver = createResolver(import.meta.url)
    const serverTypes = resolver.resolve('./runtime/types.d.ts')
    const nitroMajor = getNitroVersion(nuxt)
    const usesRendererPlugin = Array.isArray((nuxt.options as { _rendererPlugins?: unknown })._rendererPlugins)

    nuxt.hook('prepare:types', ({ serverReferences }) => {
      serverReferences?.push({ path: serverTypes })
    })

    if (nitroMajor) {
      if (nitroMajor === 2 && usesRendererPlugin) {
        nuxt.hook('nitro:prepare:types', ({ references }) => {
          references.push({ path: serverTypes })
        })
      }

      addTypeTemplate({
        filename: 'types/html-validator.d.ts',
        getContents: () => {
          if (nitroMajor === 2) {
            if (usesRendererPlugin) {
              return [
                `import type { NuxtServerHooks } from 'nuxt/schema'`,
                '',
                `declare module 'nitropack' {`,
                `  interface NitroRuntimeHooks {`,
                `    'html-validator:check': NuxtServerHooks['html-validator:check']`,
                `  }`,
                `}`,
                '',
                `declare module 'nitropack/types' {`,
                `  interface NitroRuntimeHooks {`,
                `    'html-validator:check': NuxtServerHooks['html-validator:check']`,
                `  }`,
                `}`,
                '',
              ].join('\n')
            }

            return [
              `import type { H3Event } from 'h3'`,
              `import type { Result } from 'html-validate'`,
              `import type { RenderResponse } from 'nitropack'`,
              '',
              `declare module 'nitropack' {`,
              `  interface NitroRuntimeHooks {`,
              `    'html-validator:check': (result: { valid: boolean, results: Result[] }, response: Partial<RenderResponse>, context: {`,
              `      event: H3Event`,
              `    }) => void | Promise<void>`,
              `  }`,
              `}`,
              '',
              `declare module 'nitropack/types' {`,
              `  interface NitroRuntimeHooks {`,
              `    'html-validator:check': (result: { valid: boolean, results: Result[] }, response: Partial<RenderResponse>, context: {`,
              `      event: H3Event`,
              `    }) => void | Promise<void>`,
              `  }`,
              `}`,
              '',
            ].join('\n')
          }

          return [
            `import type { NuxtServerHooks } from 'nuxt/schema'`,
            '',
            `declare module 'nitro/types' {`,
            `  interface NitroRuntimeHooks {`,
            `    'html-validator:check': NuxtServerHooks['html-validator:check']`,
            `  }`,
            `}`,
            '',
          ].join('\n')
        },
      }, { nitro: true })
    }

    if (nuxt.options._prepare || moduleOptions.enabled === false) {
      return
    }

    logger.info(`Using ${colors.bold('html-validate')} to validate server-rendered HTML`)

    const { usePrettier, failOnError, options, logLevel, ignore } = moduleOptions as Required<ModuleOptions>

    if (nuxt.options.htmlValidator?.options?.extends) {
      options.extends = nuxt.options.htmlValidator.options.extends
    }

    if (nuxt.options.dev) {
      addRendererPlugin({
        nuxt: resolver.resolve('./runtime/server/renderer'),
        nitro2: resolver.resolve('./runtime/server/nitro'),
      })

      nuxt.hook('nitro:config', (config) => {
        config.virtual = config.virtual || {}
        const serialisedOptions = genObjectFromRawEntries(Object.entries(moduleOptions).map(([key, value]) => {
          if (key !== 'ignore') return [key, JSON.stringify(value, null, 2)]
          const ignore = value as ModuleOptions['ignore'] || []
          return [key, genArrayFromRaw(ignore.map(v => typeof v === 'string' ? JSON.stringify(v) : v.toString()))]
        }))
        config.virtual['#html-validator-config'] = `export default ${serialisedOptions}`
      })
    }

    if (!nuxt.options.dev) {
      const validatorPath = await resolvePath(fileURLToPath(new URL('./runtime/validator', import.meta.url)))
      const { useChecker, getValidator, isIgnored } = await import(isWindows ? pathToFileURL(validatorPath).href : validatorPath)
      const validator = getValidator(options)
      const { checkHTML, invalidPages } = useChecker(validator, usePrettier, logLevel)

      if (failOnError) {
        const errorIfNeeded = () => {
          if (invalidPages.length) {
            throw new Error('html-validator found errors')
          }
        }
        nuxt.hook('close', errorIfNeeded)
      }

      // Prerendering

      nuxt.hook('nitro:init', (nitro) => {
        nitro.hooks.hook('prerender:generate', (route) => {
          if (!route.contents || !route.fileName?.endsWith('.html')) {
            return
          }
          if (isIgnored(route.route, ignore)) {
            return
          }
          if (route.contents.match(NuxtRedirectHtmlRegex)) {
            return
          }
          checkHTML(route.route, route.contents)
        })
      })
    }
  },
})
