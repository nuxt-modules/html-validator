import { randomBytes } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { buildNuxt, loadNuxt, writeTypes } from '@nuxt/kit'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const NITROPACK_PATH_RE = /[/\\]nitropack[/\\]/

async function prepareFixture(rootDir: string) {
  const buildDir = resolve(rootDir, '.nuxt', 'test', `types-${randomBytes(4).toString('hex')}`)
  const nuxt = await loadNuxt({
    cwd: rootDir,
    ready: true,
    overrides: {
      _prepare: true,
      buildDir,
      typesDir: buildDir,
      telemetry: false,
    },
  })
  try {
    await buildNuxt(nuxt)
    await writeTypes(nuxt)
  }
  finally {
    await nuxt.close()
  }
  return buildDir
}

function createProgram(tsconfigPath: string, virtualFiles: Record<string, string> = {}) {
  const configFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile)
  if (configFile.error) {
    throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'))
  }
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, dirname(tsconfigPath))
  const resolvedVirtual = Object.fromEntries(
    Object.entries(virtualFiles).map(([file, contents]) => [resolve(file), contents]),
  )
  const host = ts.createCompilerHost(parsed.options)
  const origGetSourceFile = host.getSourceFile.bind(host)
  const origFileExists = host.fileExists.bind(host)

  host.getSourceFile = (fileName, languageVersion) => {
    const abs = resolve(fileName)
    if (abs in resolvedVirtual) {
      return ts.createSourceFile(fileName, resolvedVirtual[abs]!, languageVersion)
    }
    return origGetSourceFile(fileName, languageVersion)
  }
  host.fileExists = fileName => resolve(fileName) in resolvedVirtual || origFileExists(fileName)

  return ts.createProgram([...parsed.fileNames, ...Object.keys(resolvedVirtual)], parsed.options, host)
}

function getDiagnosticsForFile(program: ts.Program, filePath: string) {
  const sf = program.getSourceFile(resolve(filePath))
  if (!sf) {
    throw new Error(`Source file not found in program: ${filePath}`)
  }
  return ts.getPreEmitDiagnostics(program, sf).map(d => ts.flattenDiagnosticMessageText(d.messageText, ' '))
}

describe('Nuxt 5 types', () => {
  const rootDir = fileURLToPath(new URL('./fixtures/nuxt-v5', import.meta.url))
  let buildDir: string

  beforeAll(async () => {
    buildDir = await prepareFixture(rootDir)
  }, 60_000)

  afterAll(async () => {
    if (buildDir) {
      await rm(buildDir, { recursive: true, force: true })
    }
  })

  it('does not reference runtime/types.d.ts from nuxt.d.ts', async () => {
    const nuxtDts = await readFile(resolve(buildDir, 'nuxt.d.ts'), 'utf8')
    expect(nuxtDts).not.toContain('runtime/types.d.ts')
  })

  it.each(['tsconfig.app.json', 'tsconfig.json'])('does not pull nitropack v2 into %s and preserves TypedFetch', (tsconfigName) => {
    const checkFile = resolve(rootDir, 'virtual-fetch-check.ts')
    const program = createProgram(resolve(buildDir, tsconfigName), {
      [checkFile]: 'export const fetchFn = $fetch',
    })

    expect(program.getSourceFiles().some(sf => NITROPACK_PATH_RE.test(sf.fileName))).toBe(false)
    expect(getDiagnosticsForFile(program, checkFile)).toEqual([])

    const checker = program.getTypeChecker()
    const sf = program.getSourceFile(checkFile)!
    let resolvedType = ''
    sf.forEachChild((node) => {
      if (ts.isVariableStatement(node)) {
        resolvedType = checker.typeToString(checker.getTypeAtLocation(node.declarationList.declarations[0]!))
      }
    })
    expect(resolvedType).toMatch(/^TypedFetch</)
  }, 30_000)

  it('types html-validator:check in server tsconfig for both NuxtServerHooks and NitroRuntimeHooks without nitropack v2', () => {
    const validFile = resolve(rootDir, 'server/plugins/valid-check.ts')
    const invalidFile = resolve(rootDir, 'server/plugins/invalid-check.ts')
    const program = createProgram(resolve(buildDir, 'tsconfig.server.json'), {
      [validFile]: `
        import { useServerHooks } from 'nuxt/server'
        import { definePlugin } from 'nitro'

        useServerHooks().hook('html-validator:check', (result, document, context) => {
          const valid: boolean = result.valid
          const results: number = result.results.length
          const html: string = document.html
          const pathname: string = context.event.url.pathname
          // @ts-expect-error valid is boolean
          const badValid: number = result.valid
          // @ts-expect-error results is Result[]
          const badResults: string = result.results
          // @ts-expect-error html is string
          const badHtml: number = document.html
          // @ts-expect-error pathname is string
          const badPath: number = context.event.url.pathname
          void [valid, results, html, pathname, badValid, badResults, badHtml, badPath]
        })

        export default definePlugin((nitro) => {
          nitro.hooks.hook('html-validator:check', (result, document, context) => {
            const valid: boolean = result.valid
            const results: number = result.results.length
            const html: string = document.html
            const pathname: string = context.event.url.pathname
            // @ts-expect-error valid is boolean
            const badValid: number = result.valid
            // @ts-expect-error results is Result[]
            const badResults: string = result.results
            // @ts-expect-error html is string
            const badHtml: number = document.html
            // @ts-expect-error pathname is string
            const badPath: number = context.event.url.pathname
            void [valid, results, html, pathname, badValid, badResults, badHtml, badPath]
          })
        })
      `,
      [invalidFile]: `
        import { definePlugin } from 'nitro'

        export default definePlugin((nitro) => {
          nitro.hooks.hook('html-validator:check', (result) => {
            const bad: number = result.valid
            void bad
          })
        })
      `,
    })

    expect(program.getSourceFiles().some(sf => NITROPACK_PATH_RE.test(sf.fileName))).toBe(false)
    expect(getDiagnosticsForFile(program, validFile)).toEqual([])
    expect(getDiagnosticsForFile(program, invalidFile)).toEqual([
      expect.stringContaining(`Type 'boolean' is not assignable to type 'number'`),
    ])
  }, 30_000)
})

describe('Nuxt 4 types', () => {
  const rootDir = fileURLToPath(new URL('../playground', import.meta.url))
  let buildDir: string

  beforeAll(async () => {
    buildDir = await prepareFixture(rootDir)
  }, 60_000)

  afterAll(async () => {
    if (buildDir) {
      await rm(buildDir, { recursive: true, force: true })
    }
  })

  it('types html-validator:check in server tsconfig for both defineNitroPlugin and useServerHooks', () => {
    const validFile = resolve(rootDir, 'server/plugins/valid-check.ts')
    const invalidFile = resolve(rootDir, 'server/plugins/invalid-check.ts')
    const program = createProgram(resolve(buildDir, 'tsconfig.server.json'), {
      [validFile]: `
        import { useServerHooks } from 'nuxt/server'

        useServerHooks().hook('html-validator:check', (result, document, context) => {
          const valid: boolean = result.valid
          const results: number = result.results.length
          const html: string = document.html
          const pathname: string = context.event.url.pathname
          // @ts-expect-error valid is boolean
          const badValid: number = result.valid
          // @ts-expect-error results is Result[]
          const badResults: string = result.results
          // @ts-expect-error html is string
          const badHtml: number = document.html
          // @ts-expect-error pathname is string
          const badPath: number = context.event.url.pathname
          void [valid, results, html, pathname, badValid, badResults, badHtml, badPath]
        })

        export default defineNitroPlugin((nitro) => {
          nitro.hooks.hook('html-validator:check', (result, document, context) => {
            const valid: boolean = result.valid
            const results: number = result.results.length
            const html: string = document.html
            const pathname: string = context.event.url.pathname
            // @ts-expect-error valid is boolean
            const badValid: number = result.valid
            // @ts-expect-error results is Result[]
            const badResults: string = result.results
            // @ts-expect-error html is string
            const badHtml: number = document.html
            // @ts-expect-error pathname is string
            const badPath: number = context.event.url.pathname
            void [valid, results, html, pathname, badValid, badResults, badHtml, badPath]
          })
        })
      `,
      [invalidFile]: `
        export default defineNitroPlugin((nitro) => {
          nitro.hooks.hook('html-validator:check', (result) => {
            const bad: number = result.valid
            void bad
          })
        })
      `,
    })

    expect(getDiagnosticsForFile(program, resolve(rootDir, 'server/plugins/html.ts'))).toEqual([])
    expect(getDiagnosticsForFile(program, validFile)).toEqual([])
    expect(getDiagnosticsForFile(program, invalidFile)).toEqual([
      expect.stringContaining(`Type 'boolean' is not assignable to type 'number'`),
    ])
  }, 30_000)
})
