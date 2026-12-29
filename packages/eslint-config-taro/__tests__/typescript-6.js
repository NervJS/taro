const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const path = require('node:path')
const { test } = require('node:test')

// 在安装了配置包 tarball、ESLint 8.57、React 插件和 TypeScript 6.0 的消费项目中
// 运行 node --test <仓库路径>/packages/eslint-config-taro/__tests__/typescript-6.js。
// 从当前目录加载依赖，避免误用仓库根目录的 TypeScript 和 ESLint 插件。
const consumer = createRequire(path.resolve('package.json'))

test('taro/react 忽略未使用的 catch 参数，仍检查未使用的局部变量', async () => {
  const { ESLint } = consumer('eslint')
  const eslint = new ESLint({ useEslintrc: false, baseConfig: { extends: ['taro/react'] } })
  const [result] = await eslint.lintText([
    'export function parse(text: string) {',
    '  const unused = 1',
    '  try { return JSON.parse(text) } catch (err) { return null }',
    '}'
  ].join('\n'), { filePath: 'index.ts' })

  assert.deepEqual(result.messages.map(({ ruleId, severity, line }) => [ruleId, severity, line]), [
    ['@typescript-eslint/no-unused-vars', 1, 2]
  ])
})

test('taro/react 支持 TypeScript 6 并保留原有规则', async () => {
  const { ESLint } = consumer('eslint')
  assert.match(consumer('typescript').version, /^6\.0\./)
  const logs = []
  const eslint = new ESLint({
    useEslintrc: false,
    baseConfig: {
      extends: ['taro/react'],
      // 非 TTY 环境下默认日志可能被抑制。
      parserOptions: { loggerFn: message => logs.push(message) }
    }
  })
  const [result] = await eslint.lintText([
    'export class Sample { constructor() {} }',
    'const unused: number = 1',
    'export const items = new Array(1, 2)',
    'export function read() {',
    '  const items = 2',
    '  return items',
    '}'
  ].join('\n'), { filePath: 'index.tsx' })

  assert.deepEqual(logs, [])
  assert.match(consumer('@typescript-eslint/eslint-plugin/package.json').version, /^8\./)
  assert.deepEqual(result.messages.map(({ ruleId, severity }) => [ruleId, severity]), [
    ['@typescript-eslint/no-useless-constructor', 1],
    ['@typescript-eslint/no-unused-vars', 1],
    ['@typescript-eslint/no-array-constructor', 1],
    ['@typescript-eslint/no-shadow', 2]
  ])
})
