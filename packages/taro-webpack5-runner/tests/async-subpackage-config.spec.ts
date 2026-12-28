import { describe, expect, test } from 'vitest'

import {
  allocateAsyncChunksShared,
  extractNodeModulesLogicalPath,
  getModuleMatchPaths,
  matchesCondition,
  normalizeAsyncSubPackageRules,
  normalizeSourcePath,
  resolveAsyncSubPackageRule,
} from '../src/utils/asyncSubPackageConfig'

describe('matchesCondition', () => {
  test('string matches the exact module or its extension-stripped form', () => {
    expect(matchesCondition('components/heavy-content/index', 'components/heavy-content/index.tsx')).toBe(true)
    expect(matchesCondition('components/heavy-content/index.tsx', 'components/heavy-content/index.tsx')).toBe(true)
    expect(matchesCondition('components/heavy-content/index', 'components/heavy-content-other/index.tsx')).toBe(false)
  })

  test('RegExp resets lastIndex and matches the normalized resource', () => {
    const re = /^components\/editor\//g
    expect(matchesCondition(re, 'components/editor/tool.ts')).toBe(true)
    expect(matchesCondition(re, 'components/editor/tool.ts')).toBe(true)
  })

  test('array is an OR of conditions', () => {
    const cond = [/^sub1\//, 'components/shared/index']
    expect(matchesCondition(cond, 'sub1/lazy/a.ts')).toBe(true)
    expect(matchesCondition(cond, 'components/shared/index.js')).toBe(true)
    expect(matchesCondition(cond, 'sub2/lazy/a.ts')).toBe(false)
  })

  test('predicate receives the normalized resource', () => {
    const seen: string[] = []
    expect(matchesCondition((resource: string) => { seen.push(resource); return resource.length > 0 }, 'a/b.ts')).toBe(true)
    expect(seen).toEqual(['a/b.ts'])
  })
})

describe('normalizeAsyncSubPackageRules', () => {
  test('normalizes roots, priority and conditions', () => {
    const rules = normalizeAsyncSubPackageRules([
      { test: 'components/heavy-content/index', root: 'async/heavy' },
      { test: /^sub1\/lazy\//, root: ['async/sub1', 'async/sub1-2'], maxSize: 1000 },
    ])
    expect(rules).toHaveLength(2)
    expect(rules[0].roots).toEqual(['async/heavy'])
    expect(rules[0].priority).toBe(0)
    expect(rules[1].roots).toEqual(['async/sub1', 'async/sub1-2'])
    expect(rules[1].maxSize).toBe(1000)
  })

  test('multiple roots require a positive maxSize', () => {
    expect(() => normalizeAsyncSubPackageRules([
      { test: /^a\//, root: ['x', 'y'] },
    ])).toThrow('必须同时配置 maxSize')
  })

  test('shared root must keep a consistent budget across rules', () => {
    expect(() => normalizeAsyncSubPackageRules([
      { test: 'a', root: ['shared', 'shared-2'], maxSize: 100 },
      { test: 'b', root: 'shared', maxSize: 200 },
    ])).toThrow('maxSize 不一致')
  })

  test('reserved roots are rejected', () => {
    expect(() => normalizeAsyncSubPackageRules(
      [{ test: 'a', root: 'shared-async-v1' }],
      { reservedRoots: ['shared-async-v1'] },
    )).toThrow('保留目录')
  })
})

describe('resolveAsyncSubPackageRule', () => {
  const rules = normalizeAsyncSubPackageRules([
    { test: /^components\/editor\//, root: 'async/editor' },
    { test: 'components/editor/heavy/index', root: 'async/heavy', priority: 10 },
    { test: 'components/other/index', root: 'async/other', priority: 10 },
  ])

  test('selects the highest priority match', () => {
    const rule = resolveAsyncSubPackageRule(rules, 'components/editor/heavy/index.tsx')
    expect(rule?.roots).toEqual(['async/heavy'])
  })

  test('falls back to a less specific rule', () => {
    const rule = resolveAsyncSubPackageRule(rules, 'components/editor/tool.ts')
    expect(rule?.roots).toEqual(['async/editor'])
  })

  test('include and exclude narrow the rule', () => {
    const includeRules = normalizeAsyncSubPackageRules([
      { test: /^components\//, include: /\.async\./, root: 'async/a', priority: 5 },
      { test: /^components\//, root: 'async/b' },
    ])
    expect(resolveAsyncSubPackageRule(includeRules, 'components/a.async.ts')?.roots).toEqual(['async/a'])
    expect(resolveAsyncSubPackageRule(includeRules, 'components/a.ts')?.roots).toEqual(['async/b'])
  })

  test('throws for equal-priority conflicting rules', () => {
    const conflict = normalizeAsyncSubPackageRules([
      { test: 'components/x/index', root: 'async/a', priority: 5 },
      { test: 'components/x/index', root: 'async/b', priority: 5 },
    ])
    expect(() => resolveAsyncSubPackageRule(conflict, 'components/x/index.tsx')).toThrow('目标配置不同')
  })
})

function allocateForRule (rule, chunks) {
  return allocateAsyncChunksShared(
    new Map([[rule.index, rule]]),
    chunks.map(chunk => ({ ...chunk, ruleIndex: rule.index }))
  )
}

describe('allocateAsyncChunksShared single rule', () => {
  test('single root places every chunk in the same directory', () => {
    const rule = normalizeAsyncSubPackageRules([{ test: 'a', root: 'async/a' }])[0]
    const allocation = allocateForRule(rule, [
      { name: 'one', size: 10 },
      { name: 'two', size: 20 },
    ])
    expect(allocation.get('one')).toBe('async/a')
    expect(allocation.get('two')).toBe('async/a')
  })

  test('multiple roots pack deterministically by descending size', () => {
    const rule = normalizeAsyncSubPackageRules([{ test: 'a', root: ['x', 'y'], maxSize: 10 }])[0]
    const allocation = allocateForRule(rule, [
      { name: 'small', size: 5 },
      { name: 'big', size: 10 },
    ])
    expect(allocation.get('big')).toBe('x')
    expect(allocation.get('small')).toBe('y')
  })

  test('throws when a single chunk exceeds the budget', () => {
    const rule = normalizeAsyncSubPackageRules([{ test: 'a', root: ['x', 'y'], maxSize: 5 }])[0]
    expect(() => allocateForRule(rule, [{ name: 'big', size: 6 }])).toThrow('超过 maxSize')
  })
})


describe('allocateAsyncChunksShared', () => {
  test('shares a physical root budget across rules', () => {
    const rules = normalizeAsyncSubPackageRules([
      { test: 'a', root: ['shared', 'x'], maxSize: 10 },
      { test: 'b', root: 'shared', maxSize: 10 },
    ])
    const byIndex = new Map(rules.map(r => [r.index, r]))
    const alloc = allocateAsyncChunksShared(byIndex, [
      { name: 'big', size: 10, ruleIndex: rules[1].index }, // single root consumes shared to 10
      { name: 'small', size: 5, ruleIndex: rules[0].index }, // must go to x, not overflow shared
    ])
    expect(alloc.get('big')).toBe('shared')
    expect(alloc.get('small')).toBe('x')
  })
})


describe('normalizeSourcePath windows drive letter', () => {
  test('lowercases the drive prefix under win32', () => {
    const desc = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    try {
      expect(normalizeSourcePath('C:\\project\\src')).toBe('c:/project/src')
    } finally {
      if (desc) Object.defineProperty(process, 'platform', desc)
    }
  })
})

describe('fixed root capacity reservation', () => {
  test('reserves smaller fixed chunks before assigning larger movable chunks', () => {
    const rules = normalizeAsyncSubPackageRules([
      { test: 'flex', root: ['a', 'b'], maxSize: 100 },
      { test: 'fixed', root: 'a', maxSize: 100 },
    ])
    const byIndex = new Map(rules.map(rule => [rule.index, rule]))
    const chunks = [
      { name: 'flex', size: 60, ruleIndex: 0 },
      { name: 'fixed', size: 50, ruleIndex: 1 },
    ]
    for (const input of [chunks, [...chunks].reverse()]) {
      const allocation = allocateAsyncChunksShared(byIndex, input)
      expect(allocation.get('fixed')).toBe('a')
      expect(allocation.get('flex')).toBe('b')
    }
  })
})

describe('node_modules and src/ logical path matching', () => {
  test('extracts logical node_modules path including pnpm nested layout', () => {
    expect(extractNodeModulesLogicalPath('/proj/node_modules/@example/biz/dist/index.js'))
      .toBe('node_modules/@example/biz/dist/index.js')
    expect(extractNodeModulesLogicalPath('/proj/node_modules/.pnpm/@example+biz@1.0.0/node_modules/@example/biz/dist/card.js'))
      .toBe('node_modules/@example/biz/dist/card.js')
    expect(extractNodeModulesLogicalPath('/proj/src/components/a.ts')).toBeNull()
  })

  test('returns both src-prefixed and sourceDir-relative paths for src modules', () => {
    const paths = getModuleMatchPaths({ resource: '/proj/src/components/popups/index.tsx' }, '/proj/src')
    expect(paths).toEqual(['src/components/popups/index.tsx', 'components/popups/index.tsx'])
  })

  test('supports monorepo workspace symlinks via resourceResolveData', () => {
    const paths = getModuleMatchPaths({
      resource: '/workspace/packages/cart-popup/dist/index.js',
      resourceResolveData: {
        descriptionFileData: { name: '@example/cart-popup' },
        relativePath: './dist/index.js',
      },
    }, '/workspace/apps/cart/src')
    expect(paths).toEqual(['node_modules/@example/cart-popup/dist/index.js'])
  })

  test('resolves rules against both src/ and legacy sourceDir-relative patterns as well as node_modules', () => {
    const rules = normalizeAsyncSubPackageRules([
      { test: /^src\/components\/popups\//, root: 'pages/cart-async' },
      { test: /^components\/legacy\//, root: 'pages/legacy-async' },
      { test: /^node_modules\/@example\/cart-popup\//, root: 'pages/pkg-async' },
    ])
    expect(resolveAsyncSubPackageRule(rules, getModuleMatchPaths({ resource: '/proj/src/components/popups/a.tsx' }, '/proj/src'))?.roots)
      .toEqual(['pages/cart-async'])
    expect(resolveAsyncSubPackageRule(rules, getModuleMatchPaths({ resource: '/proj/src/components/legacy/b.tsx' }, '/proj/src'))?.roots)
      .toEqual(['pages/legacy-async'])
    expect(resolveAsyncSubPackageRule(rules, getModuleMatchPaths({ resource: '/proj/node_modules/.pnpm/@example+cart-popup@1.0.0/node_modules/@example/cart-popup/dist/index.js' }, '/proj/src'))?.roots)
      .toEqual(['pages/pkg-async'])

    // 双候选路径代表同一物理文件：exclude 与 test/include 保持对称，命中任一等价路径均排除。
    const excludeByLegacy = normalizeAsyncSubPackageRules([
      { test: /^src\/components\//, exclude: /^components\/legacy\//, root: 'pages/cart-async' },
    ])
    const excludeBySrc = normalizeAsyncSubPackageRules([
      { test: /^components\//, exclude: /^src\/components\/legacy\//, root: 'pages/cart-async' },
    ])
    const legacyPaths = getModuleMatchPaths({ resource: '/proj/src/components/legacy/b.tsx' }, '/proj/src')
    const normalPaths = getModuleMatchPaths({ resource: '/proj/src/components/popups/a.tsx' }, '/proj/src')
    expect(resolveAsyncSubPackageRule(excludeByLegacy, legacyPaths)).toBeNull()
    expect(resolveAsyncSubPackageRule(excludeByLegacy, normalPaths)?.roots).toEqual(['pages/cart-async'])
    expect(resolveAsyncSubPackageRule(excludeBySrc, legacyPaths)).toBeNull()
    expect(resolveAsyncSubPackageRule(excludeBySrc, normalPaths)?.roots).toEqual(['pages/cart-async'])
  })

  test('keeps an anchored source-relative directory even when its name matches sourceRoot', () => {
    const paths = getModuleMatchPaths({ resource: '/proj/src/src/components/Panel.js' }, '/proj/src')
    const rules = normalizeAsyncSubPackageRules([{ test: /^src\/components\//, root: 'async-panel' }])
    expect(resolveAsyncSubPackageRule(rules, paths)?.roots).toEqual(['async-panel'])
  })

  test('does not retry negative conditions on a second spelling of the same file', () => {
    const paths = getModuleMatchPaths({ resource: '/proj/src/components/Panel.js' }, '/proj/src')
    const rules = normalizeAsyncSubPackageRules([
      { test: /^(?!components\/Panel).*\.js$/, root: 'other' },
      { test: /^components\//, exclude: resource => !resource.startsWith('components/Panel'), root: 'async-panel' },
    ])
    expect(resolveAsyncSubPackageRule(rules, paths)?.roots).toEqual(['async-panel'])
  })

  test('allows leading ../ sibling subpackage roots and rejects invalid relative paths', () => {
    const rules = normalizeAsyncSubPackageRules([
      { test: /^src\/components\/popups\//, root: '../cart-async' },
      { test: /^node_modules\/@example\/biz\//, root: ['../cart-async-1', '../cart-async-2'], maxSize: 1000 },
    ])
    expect(rules[0].roots).toEqual(['../cart-async'])
    expect(rules[1].roots).toEqual(['../cart-async-1', '../cart-async-2'])

    expect(() => normalizeAsyncSubPackageRules([{ test: 'a', root: '..' }])).toThrow('合法相对目录')
    expect(() => normalizeAsyncSubPackageRules([{ test: 'a', root: '../..' }])).toThrow('合法相对目录')
    expect(() => normalizeAsyncSubPackageRules([{ test: 'a', root: 'pages/../cart-async' }])).toThrow('合法相对目录')
    expect(() => normalizeAsyncSubPackageRules([{ test: 'a', root: './cart-async' }])).toThrow('合法相对目录')
  })
})

describe('shared async subpackage rules (minChunks / minSize)', () => {
  test('allows omitting test when minChunks >= 1 and preserves minChunks / minSize', () => {
    const rules = normalizeAsyncSubPackageRules([
      { test: /^src\/page1\//, root: 'async1' },
      { minChunks: 2, minSize: 1024, root: 'async-shared' },
      { test: /^node_modules\//, minChunks: 3, root: ['async-v1', 'async-v2'], maxSize: 10000 },
      { minChunks: 1, root: 'async-fallback' },
    ])
    expect(rules[1].test).toBeUndefined()
    expect(rules[1].minChunks).toBe(2)
    expect(rules[1].minSize).toBe(1024)
    expect(rules[1].roots).toEqual(['async-shared'])
    expect(rules[2].minChunks).toBe(3)
    expect(rules[2].roots).toEqual(['async-v1', 'async-v2'])
    expect(rules[3].test).toBeUndefined()
    expect(rules[3].minChunks).toBe(1)
    expect(rules[3].roots).toEqual(['async-fallback'])
  })

  test('requires test when minChunks is omitted', () => {
    expect(() => normalizeAsyncSubPackageRules([
      { root: 'async-shared' } as any,
    ])).toThrow('未配置 minChunks，必须配置 test')
  })

  test('validates minChunks and minSize bounds', () => {
    expect(() => normalizeAsyncSubPackageRules([{ minChunks: 0, root: 'async-shared' }])).toThrow('minChunks 必须是大于等于 1 的整数')
    expect(() => normalizeAsyncSubPackageRules([{ minChunks: -1, root: 'async-shared' }])).toThrow('minChunks 必须是大于等于 1 的整数')
    expect(() => normalizeAsyncSubPackageRules([{ minChunks: 1.5, root: 'async-shared' }])).toThrow('minChunks 必须是大于等于 1 的整数')
    expect(() => normalizeAsyncSubPackageRules([{ minChunks: 2, minSize: -1, root: 'async-shared' }])).toThrow('minSize 必须是非负数')
    expect(() => normalizeAsyncSubPackageRules([{ minChunks: 2, minSize: Number.NaN, root: 'async-shared' }])).toThrow('minSize 必须是非负数')
  })

  test('resolves shared rule with omitted test and respects include / exclude / priority', () => {
    const rules = normalizeAsyncSubPackageRules([
      { test: /^node_modules\//, minChunks: 2, root: 'async-vendors', priority: 10 },
      { minChunks: 2, exclude: /^src\/ignored\//, root: 'async-common', priority: 0 },
    ])
    expect(resolveAsyncSubPackageRule(rules, 'node_modules/pkg/index.js')?.roots).toEqual(['async-vendors'])
    expect(resolveAsyncSubPackageRule(rules, ['src/shared/util.ts', 'shared/util.ts'])?.roots).toEqual(['async-common'])
    expect(resolveAsyncSubPackageRule(rules, ['src/ignored/a.ts', 'ignored/a.ts'])).toBeNull()
  })

  test('rejects minSize without minChunks and rejects minSize > maxSize', () => {
    expect(() => normalizeAsyncSubPackageRules([
      { test: /^src\/a\//, minSize: 1024, root: 'async-a' },
    ])).toThrow('必须同时配置 minChunks')

    expect(() => normalizeAsyncSubPackageRules([
      { minChunks: 2, minSize: 2000, maxSize: 1000, root: ['async-a', 'async-b'] },
    ])).toThrow('不能大于 maxSize')
  })

  test('extracts clean logical path from mini-css-extract-plugin CssModule identifier', () => {
    const cssMod = {
      type: 'css/mini-extract',
      identifier: () => 'css|/proj/node_modules/css-loader/dist/cjs.js!/proj/src/shared/theme.css|0|layer|supports|media}}}',
    }
    expect(getModuleMatchPaths(cssMod, '/proj/src')).toEqual(['src/shared/theme.css', 'shared/theme.css'])
  })
})

