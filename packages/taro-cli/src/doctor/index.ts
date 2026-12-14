import {
  validateConfig,
  validateEnv,
  validateEslint,
  validatePackage,
  validateRecommend
} from '@tarojs/plugin-doctor'

export function normalizeProjectConfigForValidation (projectConfig: Record<string, any>) {
  if (projectConfig?.compiler === 'rspack') {
    return {
      ...projectConfig,
      compiler: 'webpack5',
    }
  }
  if (
    projectConfig?.compiler &&
    typeof projectConfig.compiler === 'object' &&
    projectConfig.compiler.type === 'rspack'
  ) {
    return {
      ...projectConfig,
      compiler: {
        ...projectConfig.compiler,
        type: 'webpack5',
      },
    }
  }
  return projectConfig
}

export default {
  validators: [
    () => {
      return validateEnv.call(this)
    },
    (args) => {
      return validateConfig.call(this, normalizeProjectConfigForValidation(args.projectConfig), args.helper)
    },
    (args) => {
      return validatePackage.call(this, args.appPath, args.nodeModulesPath)
    },
    (args) => {
      return validateRecommend.call(this, args.appPath)
    },
    async (args) => {
      return await validateEslint.call(this, args.projectConfig, args.chalk)
    }
  ]
}
