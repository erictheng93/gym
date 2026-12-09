import { expect, type APIRequestContext } from '@playwright/test'
import { TestEnv } from '../config/test-env'

export const apiOrigin = process.env.API_BASE_URL || 'http://localhost:8056'

export const staffOrigin = new URL(TestEnv.urls.admin).origin

export async function apiData<T>(
  api: APIRequestContext,
  path: string,
  options: Parameters<APIRequestContext['fetch']>[1] = {},
  expectedStatus = 200,
): Promise<T> {
  const response = await api.fetch(`${apiOrigin}/api${path}`, { ...options, headers: { Origin: staffOrigin, ...options.headers } })
  expect(response.status(), `${options.method || 'GET'} ${path}: ${await response.text()}`).toBe(expectedStatus)
  const body = await response.json()
  expect(body).toMatchObject({ success: true })
  expect(body.data).toBeDefined()
  return body.data
}

export async function staffSession(api: APIRequestContext) {
  await apiData(api, '/auth/login', { method: 'POST', data: TestEnv.users.admin })
}
