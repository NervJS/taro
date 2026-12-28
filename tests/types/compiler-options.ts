import type { IProjectConfig } from '@tarojs/taro/types/compile'

// Exercise the project, H5 and mini declarations through the consumer entry.
export const defaultCompiler: IProjectConfig['compiler'] = 'webpack5'
export const override: IProjectConfig['compiler'] = {
  type: 'webpack5',
  runner: '@tarojs/rspack-runner'
}
export const vite: NonNullable<IProjectConfig<'vite'>['h5']>['compiler'] = 'vite'
export const rspack: NonNullable<IProjectConfig<'rspack'>['mini']>['compiler'] = {
  type: 'rspack',
  runner: './runner/weapp'
}

// @ts-expect-error The runner must be a module identifier.
export const invalidRunner: IProjectConfig<'rspack'>['compiler'] = { type: 'rspack', runner: 1 }
// @ts-expect-error An explicit compiler generic constrains the compiler type.
export const wrongCompiler: IProjectConfig<'vite'>['compiler'] = 'rspack'
