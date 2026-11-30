const apiBase = (import.meta.env?.VITE_API_BASE_URL
  ?? (import.meta.env?.PROD ? 'https://maplestory-calcs-1.onrender.com' : '')).replace(/\/+$/, '')

export class ApiError extends Error {
  constructor(message, kind, options = {}) {
    super(message, options)
    this.name = 'ApiError'
    this.kind = kind
    this.recoverable = options.recoverable ?? kind !== 'invalid-response'
  }
}

export async function apiRequest(path, init = {}) {
  // Even option reads can wake the free backend. Allow startup plus queue time.
  const timeout = AbortSignal.timeout(90000)
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  function checkCancellation(error) {
    if (signal.aborted) {
      if (signal.reason?.name === 'TimeoutError') {
        throw new Error('The calculator request timed out. Please try again.')
      }
      throw signal.reason
    }
    if (error?.name === 'AbortError') throw error
  }
  let response
  try {
    response = await fetch(`${apiBase}${path}`, { ...init, signal })
  } catch (error) {
    checkCancellation(error)
    throw new ApiError('Network unavailable. Check your connection and try again.', 'network-unavailable')
  }
  let data
  try {
    data = await response.json()
  } catch (error) {
    checkCancellation(error)
    if (response.status === 429) {
      throw new ApiError('Too many calculations. Please wait a minute and try again.', 'unexpected-server-error')
    }
    if (response.status >= 500) {
      throw new ApiError('The backend is unavailable, starting up or busy. Please try again shortly.', 'backend-unavailable')
    }
    throw new ApiError('The server returned an invalid response. Please try again.', 'invalid-response', { recoverable: false })
  }
  if (!response.ok) {
    const detail = data?.detail
    const detailMessage = Array.isArray(detail)
      ? detail.map(item => item.msg).join('; ')
      : typeof detail === 'string' ? detail : 'Calculation failed. Please try again.'
    const message = response.status >= 500
      ? /queue is full/i.test(detailMessage)
        ? detailMessage
        : 'The backend is unavailable, starting up or busy. Please try again shortly.'
      : detailMessage
    throw new ApiError(message, response.status >= 500 ? 'backend-unavailable' : 'unexpected-server-error')
  }
  if (data == null || typeof data !== 'object') {
    throw new ApiError('The server returned an invalid response. Please try again.', 'invalid-response', { recoverable: false })
  }
  return data
}
