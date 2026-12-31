import fs from 'node:fs'
import path from 'node:path'

const REG_WINDOWS_PATH = /^(?:[a-z]:[\\/]|\\\\)/i

function normalizePath (filePath: string) {
  return filePath.replace(/\\/g, '/')
}

function safeRealpath (p: string): string {
  try {
    return fs.realpathSync(p)
  } catch {
    return p
  }
}

function getPathUtils (...paths: string[]) {
  return paths.some(p => REG_WINDOWS_PATH.test(p)) ? path.win32 : path
}

// 返回 to 相对 from 的产物名（正斜杠）；to 不在 from 内时返回 null
function resolveInsideOf (from: string, to: string): string | null {
  const pathUtils = getPathUtils(from, to)
  const compute = (a: string, b: string) => {
    const relativePath = pathUtils.relative(a, b)
    const normalized = normalizePath(relativePath)
    const inside = normalized && normalized !== '..' && !normalized.startsWith('../') && !pathUtils.isAbsolute(relativePath)
    return inside ? normalized : null
  }
  // 先按原路径比较；失败时用 realpath 重试，避免项目根经符号链接解析后前缀不一致
  return compute(from, to) ?? compute(safeRealpath(from), safeRealpath(to))
}

function stripExt (name: string): string {
  const ext = path.posix.extname(name)
  return ext ? name.slice(0, -ext.length) : name
}

export function getComponentName (componentPath: string, sourceDir: string, isBuildPlugin = false) {
  const pathUtils = getPathUtils(componentPath, sourceDir)
  let componentName: string

  if (pathUtils.isAbsolute(componentPath)) {
    const relativeName = resolveInsideOf(sourceDir, componentPath)
    if (!relativeName) {
      throw new Error(
        `Component "${componentPath}" must be inside sourceDir "${sourceDir}" to generate its output path.`
      )
    }
    componentName = relativeName
  } else {
    componentName = normalizePath(componentPath)
  }

  componentName = stripExt(componentName)
  if (isBuildPlugin) {
    componentName = componentName.replace(/^plugin\//, '')
  }

  return componentName
}

export function isPathInsideOf (dir: string, target: string): boolean {
  return resolveInsideOf(dir, target) != null
}

// 按输出名计算产物文件之间的相对引用路径（wxml <import src>）。
// 产物布局由输出名决定，按输出名计算不受源码路径/符号链接影响。
export function getRelativeOutputPath (fromName: string, toFile: string): string {
  const fromDirs = fromName.split('/').filter(Boolean)
  fromDirs.pop()
  const toSegs = toFile.split('/').filter(Boolean)
  const toFileName = toSegs.pop() as string

  let common = 0
  while (common < fromDirs.length && common < toSegs.length && fromDirs[common] === toSegs[common]) {
    common++
  }

  const ups = fromDirs.length - common
  const rel = `${'../'.repeat(ups)}${toSegs.slice(common).concat(toFileName).join('/')}`
  return ups === 0 ? `./${rel}` : rel
}

export function getNpmComponentName (componentPath: string, context: string): string {
  let name = resolveInsideOf(context, componentPath)
  if (name == null) {
    // 不在 context 内：去掉盘符/根前缀，避免 Windows 盘符进入产物路径
    name = normalizePath(componentPath).replace(/^(?:[a-z]:)?\/+/i, '')
  }
  return stripExt(name).replace(/node_modules/gi, 'npm')
}
