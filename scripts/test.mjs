import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const testsDir = path.resolve(__dirname, '../tests')
const files = fs
  .readdirSync(testsDir)
  .filter((f) => f.endsWith('.test.mjs'))
  .sort()

if (files.length === 0) {
  console.error('No test files found in tests/')
  process.exit(1)
}

for (const file of files) {
  await import(pathToFileURL(path.join(testsDir, file)).href)
}
