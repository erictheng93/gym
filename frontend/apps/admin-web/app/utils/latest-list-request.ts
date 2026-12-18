// Share pending reads by key, but only let the most recently selected request update the list.
export function createLatestListRequest<K, T = void>() {
  const pending = new Map<K, { id: symbol; promise: Promise<T> }>()
  let selected: symbol | undefined

  function run(key: K, force: boolean, load: (isCurrent: () => boolean) => Promise<T>) {
    const existing = pending.get(key)
    if (!force && existing) {
      selected = existing.id
      return existing.promise
    }

    const id = Symbol()
    selected = id
    const promise = load(() => selected === id).finally(() => {
      if (pending.get(key)?.id === id) pending.delete(key)
    })
    pending.set(key, { id, promise })
    return promise
  }

  function clear() {
    selected = undefined
    pending.clear()
  }

  return { run, clear }
}
