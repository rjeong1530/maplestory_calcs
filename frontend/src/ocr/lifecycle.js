// Retained pages do not unmount: close when their host gains a hidden ancestor.
export function bindOcrLifecycle(session, host, browser = window) {
  if (!host) throw new Error('OCR needs a mounted import host.')
  let disposed = false
  const close = () => { if (!disposed) { session.close(); dispose() } }
  const check = () => { if (!host.isConnected || host.closest('[hidden]')) close() }
  const observer = new browser.MutationObserver(check)
  function dispose() {
    if (disposed) return
    disposed = true
    observer.disconnect()
    browser.removeEventListener('pagehide', close)
    browser.removeEventListener('popstate', close)
  }
  browser.addEventListener('pagehide', close)
  browser.addEventListener('popstate', close)
  observer.observe(host.ownerDocument.documentElement, {
    subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'],
  })
  check()
  return close
}
