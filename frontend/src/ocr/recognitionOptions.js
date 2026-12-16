import { apiRequest } from '../api.js'
import { flameOptionsContext, loadFlameOptions } from './flameOptions.js'
import { potentialOptionsContext, loadPotentialOptions } from './potentialOptions.js'

// Bounded, session-local cache of canonical option responses only (never OCR data).
export function createRecognitionOptions(request = apiRequest) {
  const cache = new Map()
  const put = (key, value) => {
    cache.delete(key); cache.set(key, structuredClone(value))
    while (cache.size > 8) cache.delete(cache.keys().next().value)
  }
  return {
    clear: () => cache.clear(),
    async load(equipment, { flame, potential, offenseStat, signal, seeds } = {}) {
      const contexts = {}
      if (flame) contexts.flame = flameOptionsContext(equipment, offenseStat)
      if (potential) contexts.potential = potentialOptionsContext(equipment)
      for (const [kind, context] of Object.entries(contexts)) {
        if (seeds?.[kind]?.key === context.key) put(`${kind}:${context.key}`, seeds[kind])
      }
      const missing = Object.keys(contexts).filter(kind => !cache.has(`${kind}:${contexts[kind].key}`))
      const results = {}, errors = {}
      if (missing.length) {
        const params = new URLSearchParams()
        for (const kind of missing) for (const [key, value] of contexts[kind].params) params.set(key, value)
        // Both existing loaders receive one combined endpoint response.
        let pending
        const sharedRequest = () => pending ??= request(`/api/item-options?${params}`, { signal })
        try {
          for (const kind of missing) {
            const snapshot = kind === 'flame'
              ? await loadFlameOptions(equipment, { offenseStat, signal, request: sharedRequest })
              : await loadPotentialOptions(equipment, { signal, request: sharedRequest })
            if (signal.aborted) throw signal.reason
            put(`${kind}:${contexts[kind].key}`, snapshot)
          }
        } catch {
          if (signal.aborted) throw signal.reason
          for (const kind of missing) errors[kind] = 'item-options-unavailable'
        }
      }
      for (const [kind, context] of Object.entries(contexts)) {
        results[kind] = cache.get(`${kind}:${context.key}`)
      }
      return { ...results, errors }
    },
  }
}
