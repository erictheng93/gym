import type { ApiMember } from './useMembers'

export function useMemberPicker(selectedId: () => string) {
  const { fetchMemberOptions, getMember } = useMembers()
  const members = ref<ApiMember[]>([])
  const query = ref('')
  let latest = 0

  async function loadOptions() {
    const request = ++latest
    const rows = [...await fetchMemberOptions(query.value)]
    if (request !== latest) return
    const id = selectedId()
    if (id && !rows.some(row => row.id === id)) {
      const selected = members.value.find(row => row.id === id) ?? await getMember(id)
      if (selected) rows.unshift(selected)
    }
    if (request === latest) members.value = rows
  }

  watch(query, (_, __, cleanup) => {
    latest++
    const timer = setTimeout(loadOptions, 200)
    cleanup(() => clearTimeout(timer))
  })
  return { members, query, loadOptions }
}
