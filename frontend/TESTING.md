# 測試指南

本專案單元測試使用 Vitest（`frontend/vitest.config.ts`，測試檔與原始碼同目錄，例如 `apps/admin-web/app/composables/useAuth.test.ts`）；E2E 使用 Playwright。

## 快速開始

### 運行測試

```bash
# 在 frontend 目錄下運行
cd frontend

# 運行所有測試
bun run test

# 監聽模式（推薦開發時使用）
bun run test --watch

# UI 模式
bun run test:ui

# 生成測試覆蓋率報告
bun run test:coverage
```

## 測試結構

測試文件應該與被測試的文件放在同一目錄，並使用 `.test.ts` 或 `.spec.ts` 作為後綴。

```
apps/admin-web/app/
  utils/
    validation.ts          # 被測試的文件
    validation.test.ts     # 測試文件
  components/
    Button.vue
    Button.test.ts
```

## 編寫測試

### 基本範例

```typescript
import { describe, it, expect } from 'vitest'
import { myFunction } from './myFunction'

describe('myFunction', () => {
  it('should return correct result', () => {
    const result = myFunction(1, 2)
    expect(result).toBe(3)
  })
})
```

### Vue 組件測試

```typescript
import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import MyComponent from './MyComponent.vue'

describe('MyComponent', () => {
  it('should render correctly', () => {
    const wrapper = mount(MyComponent, {
      props: {
        title: 'Test Title'
      }
    })
    expect(wrapper.text()).toContain('Test Title')
  })
})
```

## Git Hooks

`.husky/pre-commit` 目前是停用狀態（直接 `exit 0`，原因是 Windows symlink 問題），提交時不會自動跑測試或 lint。
`frontend/package.json` 的 `lint-staged` 設定為 `eslint --fix`（ts/tsx/vue）與 `prettier --write`（json/md），可手動執行：

```bash
cd frontend && bun run lint-staged
```

## CI/CD

CI 設定於 `.github/workflows/ci.yml`（PR 與 push 時執行）：lint、typecheck、`bunx vitest run`、build，
PR 另外會執行 Playwright E2E（見 `frontend/e2e/README.md`）。

## E2E 測試

Playwright 測試位於 `frontend/e2e/`，指令為 `bun run test:e2e`，前置條件見 `e2e/README.md` 與 `docs/testing/E2E-TEST-SETUP.md`。

## 測試覆蓋率

生成覆蓋率報告：

```bash
bun run test:coverage
```

報告會生成在 `frontend/coverage/` 目錄。

## 最佳實踐

1. **測試命名**：使用描述性的測試名稱，說明測試的行為
   ```typescript
   it('should return error when input is invalid')
   ```

2. **測試隔離**：每個測試應該獨立，不依賴其他測試的結果

3. **AAA 模式**：Arrange（準備）、Act（執行）、Assert（斷言）
   ```typescript
   it('should calculate total', () => {
     // Arrange
     const items = [1, 2, 3]

     // Act
     const total = calculateTotal(items)

     // Assert
     expect(total).toBe(6)
   })
   ```

4. **避免測試實現細節**：測試公共 API 和行為，而不是內部實現

5. **使用 describe 分組**：將相關的測試組織在一起

## 常見問題

### 測試運行緩慢

考慮使用 `--run` 參數來避免 watch 模式：

```bash
bun run test --run
```

### 測試找不到模組

確保 `vitest.config.ts` 中的 `alias` 配置正確：

```typescript
resolve: {
  alias: {
    '~': resolve(__dirname, 'apps/admin-web/app'),
  }
}
```

## 參考資源

- [Vitest 官方文檔](https://vitest.dev/)
- [Vue Test Utils 官方文檔](https://test-utils.vuejs.org/)
- [@nuxt/test-utils 文檔](https://nuxt.com/docs/getting-started/testing)
