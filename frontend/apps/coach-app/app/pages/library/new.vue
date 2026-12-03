<template>
  <main class="page--mobile">
    <button type="button" class="back rise" @click="router.back()">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 19l-7-7 7-7" /></svg>返回
    </button>
    <header class="lt rise"><h1>新增教學資源</h1></header>
    <form class="card card--flush fx rise" style="--i: 1" @submit.prevent="handleSubmit">
      <section class="form-section">
        <h2 class="form-section__title">資源類型</h2>
        <p class="form-section__desc">決定資源庫中的分類與縮圖樣式</p>
        <div class="types">
          <button type="button" class="ty" :aria-pressed="form.type === 'EXERCISE'" @click="form.type = 'EXERCISE'">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 6.5l11 11M21 21l-1-1M3 3l1 1M18 22l4-4M2 6l4-4M3 10l7-7M14 21l7-7" /></svg>動作
          </button>
          <button type="button" class="ty" :aria-pressed="form.type === 'VIDEO'" @click="form.type = 'VIDEO'">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3l14 9-14 9V3z" /></svg>影片
          </button>
          <button type="button" class="ty" :aria-pressed="form.type === 'DOCUMENT'" @click="form.type = 'DOCUMENT'">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8zM14 2v6h6M9 13h6M9 17h6" /></svg>文件
          </button>
        </div>
      </section>
      <section class="form-section">
        <h2 class="form-section__title">基本資訊</h2>
        <p class="form-section__desc">名稱、分類與難度</p>
        <div class="col">
          <div class="field">
            <label class="field__label" for="n-n">名稱 <span class="req">*</span></label>
            <input id="n-n" v-model="form.name" class="input" type="text" required placeholder="例如：槓鈴深蹲" />
          </div>
          <div class="field">
            <label class="field__label" for="n-c">分類</label>
            <input id="n-c" v-model="form.category" class="input" type="text" placeholder="例如：下肢訓練" />
          </div>
          <div class="field">
            <span class="field__label">難度（再點一次可取消）</span>
            <div class="dif">
              <button type="button" class="chip" :aria-pressed="form.difficulty === 'BEGINNER'" @click="form.difficulty = form.difficulty === 'BEGINNER' ? '' : 'BEGINNER'"><i style="color: var(--color-success)" />初階</button>
              <button type="button" class="chip" :aria-pressed="form.difficulty === 'INTERMEDIATE'" @click="form.difficulty = form.difficulty === 'INTERMEDIATE' ? '' : 'INTERMEDIATE'"><i style="color: var(--color-warning)" />中階</button>
              <button type="button" class="chip" :aria-pressed="form.difficulty === 'ADVANCED'" @click="form.difficulty = form.difficulty === 'ADVANCED' ? '' : 'ADVANCED'"><i style="color: var(--color-error)" />進階</button>
            </div>
          </div>
        </div>
      </section>
      <section class="form-section">
        <h2 class="form-section__title">肌群與器材</h2>
        <p class="form-section__desc">編輯標籤，× 刪除</p>
        <p class="sub">目標肌群</p>
        <div class="tg">
          <span v-for="(item, idx) in form.muscle_groups" :key="idx">
            <input v-model="form.muscle_groups[idx]" type="text" placeholder="例如：股四頭肌" aria-label="目標肌群 {{ idx + 1 }}" />
            <button type="button" :aria-label="`刪除目標肌群`" @click="form.muscle_groups.splice(idx, 1)"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18L18 6M6 6l12 12" /></svg></button>
          </span>
          <button type="button" class="addp" @click="form.muscle_groups.push('')"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14" /></svg>新增肌群</button>
        </div>
        <p class="sub">所需器材</p>
        <div class="tg">
          <span v-for="(item, idx) in form.equipment" :key="idx">
            <input v-model="form.equipment[idx]" type="text" placeholder="例如：槓鈴" aria-label="所需器材 {{ idx + 1 }}" />
            <button type="button" :aria-label="`刪除所需器材`" @click="form.equipment.splice(idx, 1)"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18L18 6M6 6l12 12" /></svg></button>
          </span>
          <button type="button" class="addp" @click="form.equipment.push('')"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14" /></svg>新增器材</button>
        </div>
      </section>
      <section class="form-section">
        <h2 class="form-section__title">說明</h2>
        <p class="form-section__desc">動作簡介</p>
        <div class="field">
          <label class="field__label" for="n-d">說明</label>
          <textarea id="n-d" v-model="form.description" class="textarea" rows="3" placeholder="動作簡介..." />
        </div>
      </section>
      <section class="form-section">
        <h2 class="form-section__title">動作步驟</h2>
        <p class="form-section__desc">依序說明做法</p>
        <div v-for="(item, idx) in form.instructions" :key="idx" class="li">
          <span class="n">{{ idx + 1 }}</span>
          <input v-model="form.instructions[idx]" class="input" type="text" placeholder="輸入步驟說明" :aria-label="`步驟 ${idx + 1}`" />
          <button type="button" class="del" aria-label="刪除步驟" @click="form.instructions.splice(idx, 1)"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18L18 6M6 6l12 12" /></svg></button>
        </div>
        <button type="button" class="add" @click="form.instructions.push('')"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14" /></svg>新增步驟</button>
      </section>
      <section class="form-section">
        <h2 class="form-section__title">教學提示與常見錯誤</h2>
        <p class="form-section__desc">協助其他教練掌握重點</p>
        <p class="sub">教學提示</p>
        <div v-for="(item, idx) in form.tips" :key="idx" class="li">
          <span class="ic tone-peach"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6M10 22h4M12 2a7 7 0 00-4 12.7c.6.5 1 1.3 1 2.3h6c0-1 .4-1.8 1-2.3A7 7 0 0012 2z" /></svg></span>
          <input v-model="form.tips[idx]" class="input" type="text" placeholder="輸入教學提示" :aria-label="`教學提示 ${idx + 1}`" />
          <button type="button" class="del" aria-label="刪除提示" @click="form.tips.splice(idx, 1)"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18L18 6M6 6l12 12" /></svg></button>
        </div>
        <button type="button" class="add" @click="form.tips.push('')"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14" /></svg>新增提示</button>
        <p class="sub">常見錯誤</p>
        <div v-for="(item, idx) in form.common_mistakes" :key="idx" class="li">
          <span class="ic tone-rose"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" /></svg></span>
          <input v-model="form.common_mistakes[idx]" class="input" type="text" placeholder="輸入常見錯誤" :aria-label="`常見錯誤 ${idx + 1}`" />
          <button type="button" class="del" aria-label="刪除錯誤" @click="form.common_mistakes.splice(idx, 1)"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18L18 6M6 6l12 12" /></svg></button>
        </div>
        <button type="button" class="add" @click="form.common_mistakes.push('')"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14" /></svg>新增常見錯誤</button>
      </section>
      <section class="form-section">
        <h2 class="form-section__title">媒體連結</h2>
        <p class="form-section__desc">影片網址僅在類型為「影片」時顯示</p>
        <div class="col">
          <div v-if="form.type === 'VIDEO'" class="field">
            <label class="field__label" for="n-v">影片網址</label>
            <input id="n-v" v-model="form.video_url" class="input" type="url" placeholder="https://youtube.com/..." />
          </div>
          <div class="field">
            <label class="field__label" for="n-t">縮圖網址</label>
            <input id="n-t" v-model="form.thumbnail_url" class="input" type="url" placeholder="https://..." />
          </div>
        </div>
      </section>
      <div class="form-actions">
        <button type="submit" class="btn btn-primary btn-xl" :disabled="submitting || !form.name">
          <span v-if="submitting" class="spin" />
          {{ submitting ? '儲存中...' : '儲存資源' }}
        </button>
      </div>
    </form>
  </main>
</template>

<script setup lang="ts">
definePageMeta({
  middleware: 'auth',
})

const router = useRouter()
const { success, error: showError } = useToast()
const { createMaterial } = useTeachingMaterials()

const submitting = ref(false)
const form = ref({
  name: '',
  type: 'EXERCISE' as 'EXERCISE' | 'VIDEO' | 'DOCUMENT',
  category: '',
  difficulty: '',
  muscle_groups: [''] as string[],
  equipment: [''] as string[],
  description: '',
  instructions: [''] as string[],
  tips: [''] as string[],
  common_mistakes: [''] as string[],
  video_url: '',
  thumbnail_url: '',
})

const handleSubmit = async () => {
  submitting.value = true

  const data = {
    name: form.value.name,
    type: form.value.type,
    category: form.value.category || undefined,
    difficulty: form.value.difficulty || undefined,
    muscle_groups: form.value.muscle_groups.filter(m => m.trim()),
    equipment: form.value.equipment.filter(e => e.trim()),
    description: form.value.description || undefined,
    instructions: form.value.instructions.filter(i => i.trim()),
    tips: form.value.tips.filter(t => t.trim()),
    common_mistakes: form.value.common_mistakes.filter(m => m.trim()),
    video_url: form.value.video_url || undefined,
    thumbnail_url: form.value.thumbnail_url || undefined,
  }

  const result = await createMaterial(data)

  if (result.success) {
    success('教學資源已建立')
    router.push('/library')
  } else {
    showError(result.message || '建立失敗')
  }

  submitting.value = false
}
</script>

<style scoped>
.lt { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; padding: 4px 0 18px; }
.lt h1 { font-size: 34px; line-height: 1.15; font-weight: 700; letter-spacing: -0.01em; }
.back { display: inline-flex; align-items: center; gap: 2px; height: 44px; margin: 4px 0 0 -10px; padding: 0 14px 0 6px; border: 0; background: none; color: var(--color-accent); font: 600 16px/1 var(--font-body); }
.state { display: flex; justify-content: center; padding: 48px 0; color: var(--color-accent); }
.btn-xl { height: 52px; padding: 0 24px; font-size: 16px; }
.tone-peach { background: var(--pastel-peach); color: var(--pastel-peach-ink); }
.tone-rose { background: linear-gradient(180deg, #ffd6d2 0%, #ffecea 100%); color: #92403a; }
.fx .form-section { padding: 22px 20px; }
.form-section__desc { margin-bottom: 16px; font-size: 13px; color: var(--color-text-secondary); }
.fx .input, .fx .textarea { font-size: 16px; }
.req { color: var(--color-error-ink); }
.col { display: flex; flex-direction: column; gap: 18px; }
.types { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
.ty { height: 88px; border: 0; border-radius: var(--radius-lg); background: var(--color-bg-tertiary); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; font: 600 14px/1 var(--font-body); color: var(--color-text-primary); }
.ty[aria-pressed='true'] { background: var(--color-accent-light); color: var(--color-accent); box-shadow: inset 0 0 0 1.5px var(--color-accent); }
.dif { display: flex; gap: 8px; }
.dif .chip { flex: 1; height: 44px; justify-content: center; padding: 0 8px; box-shadow: inset 0 0 0 1.5px var(--color-border-strong); background: transparent; }
.dif .chip[aria-pressed='true'] { box-shadow: none; background: var(--color-text-primary); color: var(--color-bg-primary); }
.dif .chip i { width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
.sub { font-size: 14px; font-weight: 700; margin: 20px 0 10px; }
.sub:first-of-type { margin-top: 0; }
.tg { display: flex; flex-wrap: wrap; gap: 8px; }
.tg span { display: inline-flex; align-items: center; height: 44px; padding: 0 4px 0 16px; border-radius: 99px; background: var(--color-accent-light); color: var(--color-accent-pressed); }
.tg span input { width: 9em; border: 0; outline: 0; background: transparent; color: inherit; font: 600 16px/1 var(--font-body); }
.tg span button { width: 36px; height: 36px; border: 0; border-radius: 50%; background: transparent; color: inherit; display: grid; place-items: center; }
.tg .addp { display: inline-flex; align-items: center; gap: 4px; height: 44px; padding: 0 16px 0 12px; border: 0; border-radius: 99px; background: transparent; box-shadow: inset 0 0 0 1.5px var(--color-border-strong); color: var(--color-accent); font: 600 15px/1 var(--font-body); }
.li { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.li .input { flex: 1; min-width: 0; }
.li .n { width: 32px; height: 32px; border-radius: 50%; flex-shrink: 0; display: grid; place-items: center; font-size: 14px; font-weight: 700; background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.li .ic { width: 32px; height: 32px; border-radius: 10px; flex-shrink: 0; display: grid; place-items: center; }
.del { width: 44px; height: 44px; border: 0; border-radius: 50%; flex-shrink: 0; display: grid; place-items: center; background: var(--color-error-light); color: var(--color-error-ink); }
.add { display: flex; align-items: center; justify-content: center; gap: 6px; width: 100%; height: 48px; margin-top: 4px; border: 1.5px dashed var(--color-border-strong); border-radius: var(--radius-full); background: transparent; font: 600 14px/1 var(--font-body); color: var(--color-accent); }
.form-actions { border-radius: 0; }
.form-actions .btn { flex: 1; }
.danger { padding: 22px 20px 24px; border-top: 1px solid var(--color-divider); }
.danger p { font-size: 13px; color: var(--color-text-secondary); margin: 4px 0 14px; }
.danger__title { color: var(--color-error-ink); }
</style>
