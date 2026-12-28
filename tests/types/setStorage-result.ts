import Taro from '../../packages/taro'

type StorageResult = Awaited<ReturnType<typeof Taro.setStorage>>

export const withoutHostFlag: Pick<StorageResult, 'success'> = {}
// @ts-expect-error A host may omit the flag but cannot send a string.
export const invalidHostFlag: Pick<StorageResult, 'success'> = { success: 'true' }

export async function readSuccess (): Promise<boolean | undefined> {
  const res = await Taro.setStorage({ key: 'user', data: { id: 1 } })
  return res.success
}
