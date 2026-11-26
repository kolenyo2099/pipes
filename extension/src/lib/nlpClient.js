let worker, nextId = 0, idleTimer
const pending = new Map()
// Loaded models hold hundreds of MB in the worker; drop it after 5 idle minutes and reload on the next request.
const IDLE_MS = 5 * 60_000
const idle = () => { if (!pending.size) idleTimer = setTimeout(() => { worker?.terminate(); worker = null }, IDLE_MS) }

function failAll(error) {
  for (const task of pending.values()) { clearTimeout(task.timer); task.reject(error) }
  pending.clear()
  worker?.terminate()
  worker = null
}

export function requestNlp(message, onProgress = () => {}) {
  clearTimeout(idleTimer)
  if (!worker) {
    worker = new Worker(new URL('../workers/nlpWorker.js', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }) => {
      const task = pending.get(data.id)
      if (!task) return
      if (data.progress) { task.onProgress(data.progress); return }
      clearTimeout(task.timer)
      pending.delete(data.id)
      data.error ? task.reject(new Error(data.error)) : task.resolve(data.result)
      idle()
    }
    worker.onerror = event => failAll(new Error(event.message || 'NLP worker failed'))
  }
  const id = ++nextId
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => failAll(new Error('NLP worker timed out')), message.type === 'install' ? 30 * 60_000 : 5 * 60_000)
    pending.set(id, { resolve, reject, onProgress, timer })
    worker.postMessage({ ...message, id })
  })
}
