import path from 'node:path'

const REG_WINDOWS_PATH = /^(?:[a-z]:[\\/]|\\\\)/i

function normalizePath (filePath: string) {
  return filePath.replace(/\\/g, '/')
}

export function getComponentName (componentPath: string, sourceDir: string, isBuildPlugin = false) {
  const pathUtils = REG_WINDOWS_PATH.test(componentPath) || REG_WINDOWS_PATH.test(sourceDir) ? path.win32 : path
  const relativePath = pathUtils.relative(sourceDir, componentPath)
  const normalizedRelativePath = normalizePath(relativePath)

  if (
    !normalizedRelativePath ||
    normalizedRelativePath === '..' ||
    normalizedRelativePath.startsWith('../') ||
    pathUtils.isAbsolute(relativePath)
  ) {
    throw new Error(
      `Component "${componentPath}" must be inside sourceDir "${sourceDir}" to generate its output path.`
    )
  }

  let componentName = normalizedRelativePath.replace(path.posix.extname(normalizedRelativePath), '')
  if (isBuildPlugin) {
    componentName = componentName.replace(/^plugin\//, '')
  }

  return componentName
}
