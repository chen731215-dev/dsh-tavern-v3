import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rollup } from '@rollup/wasm-node'
import ts from 'typescript'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const libDir = path.join(rootDir, 'lib')

fs.mkdirSync(libDir, { recursive: true })

/**
 * Pure in-process Rollup plugin:
 *  - Resolves extensionless relative TS/TSX/JS imports and directory index files
 *  - Imports `.css` files as default-exported strings
 *  - Transpiles `.ts` / `.tsx` using TypeScript `react-jsx`
 */
export function createTsCssPlugin() {
  const exts = ['.ts', '.tsx', '.js', '.jsx', '.mjs']

  function tryResolveFile(basePath) {
    if (fs.existsSync(basePath) && fs.statSync(basePath).isFile()) return basePath
    for (const ext of exts) {
      const candidate = basePath + ext
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
    }
    if (fs.existsSync(basePath) && fs.statSync(basePath).isDirectory()) {
      for (const ext of exts) {
        const idx = path.join(basePath, 'index' + ext)
        if (fs.existsSync(idx) && fs.statSync(idx).isFile()) return idx
      }
    }
    return null
  }

  return {
    name: 'tavern-ts-css',
    resolveId(source, importer) {
      if (!importer) return tryResolveFile(path.resolve(source))
      if (source.startsWith('.') || path.isAbsolute(source)) {
        const dir = path.dirname(importer)
        const base = path.resolve(dir, source)
        const resolved = tryResolveFile(base)
        if (resolved) return resolved
      }
      return null
    },
    load(id) {
      if (id.endsWith('.css')) {
        const css = fs.readFileSync(id, 'utf8')
        return `export default ${JSON.stringify(css)};\n`
      }
      if (id.endsWith('.json')) {
        // JSON imports (e.g. package.json version) — no extra rollup plugin needed.
        return `export default ${fs.readFileSync(id, 'utf8')};\n`
      }
      return null
    },
    transform(code, id) {
      if (!id.endsWith('.ts') && !id.endsWith('.tsx')) return null
      const result = ts.transpileModule(code, {
        fileName: id,
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
          jsx: ts.JsxEmit.ReactJSX,
          isolatedModules: true,
          esModuleInterop: true,
        },
      })
      return { code: result.outputText, map: null }
    },
  }
}

export async function bundleToString(entryFile, { format, external }) {
  const bundle = await rollup({
    input: entryFile,
    external,
    plugins: [createTsCssPlugin()],
    onwarn(warning, warn) {
      if (warning.code === 'CIRCULAR_DEPENDENCY') {
        throw new Error(`Circular dependency detected: ${warning.message}`)
      }
      warn(warning)
    },
  })
  try {
    const { output } = await bundle.generate({
      format,
      exports: 'named',
      sourcemap: false,
    })
    return output[0].code
  } finally {
    await bundle.close()
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version
  // 1. Build Host plugin (ESM, Node 20+, zero runtime npm dependencies)
  const hostRaw = await bundleToString(path.join(rootDir, 'src/host/index.ts'), {
    format: 'es',
    external: (id) => id.startsWith('node:') || id.startsWith('@deepseek-ai/'),
  })
  const hostCode =
    `// dsh-tavern v${pkgVersion} — Host bundle (built from src/host + src/storage + src/core)\n` + hostRaw
  fs.writeFileSync(path.join(libDir, 'index.js'), hostCode, 'utf8')

  // 2. Build Client plugin (CJS wrapped in DSH window.__ModuleLoader__.load)
  const clientExternals = new Set([
    'react',
    'react/jsx-runtime',
    'react-dom',
    'react-dom/client',
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-client-ui-slots',
  ])
  const clientRaw = await bundleToString(path.join(rootDir, 'src/client/index.tsx'), {
    format: 'cjs',
    external: (id) => clientExternals.has(id) || id.startsWith('@deepseek-ai/'),
  })

  const wrappedClient = [
    `// dsh-tavern v${pkgVersion} — Client bundle (built from src/client + src/core)`,
    'window.__ModuleLoader__.load({',
    '  id: "dsh-tavern",',
    '  factory: function(require) {',
    '    var module = { exports: {} };',
    '    var exports = module.exports;',
    clientRaw,
    '    return module.exports;',
    '  }',
    '});',
    '',
  ].join('\n')

  fs.writeFileSync(path.join(libDir, 'client.js'), wrappedClient, 'utf8')

  // 3. Post-build security & DSH compliance assertions
  const failures = []
  if (wrappedClient.includes('@deepseek-ai/dsh-client-ui-primitives')) {
    failures.push('Client bundle must NOT import @deepseek-ai/dsh-client-ui-primitives (DSH practice rule)')
  }
  if (wrappedClient.includes('@local/') || hostCode.includes('@local/')) {
    failures.push('Built artifacts must NOT reference @local/ package prefixes')
  }
  if (/allow-same-origin/i.test(wrappedClient)) {
    failures.push('Client bundle must NEVER use allow-same-origin on card/HUD sandboxes')
  }
  if (!wrappedClient.includes('id: "dsh-tavern"')) {
    failures.push('Client bundle missing window.__ModuleLoader__ id "dsh-tavern"')
  }
  if (/!important/i.test(wrappedClient)) {
    failures.push('Client bundle CSS must NOT use !important (zero host CSS pollution)')
  }
  if (failures.length > 0) {
    console.error('Build guard failed:\n- ' + failures.join('\n- '))
    process.exit(1)
  }

  const hostBytes = Buffer.byteLength(hostCode, 'utf8')
  const clientBytes = Buffer.byteLength(wrappedClient, 'utf8')
  console.log(`Built dsh-tavern v${pkgVersion} successfully:`)
  console.log(`  lib/index.js  (${(hostBytes / 1024).toFixed(1)} KB)`)
  console.log(`  lib/client.js (${(clientBytes / 1024).toFixed(1)} KB)`)
}
