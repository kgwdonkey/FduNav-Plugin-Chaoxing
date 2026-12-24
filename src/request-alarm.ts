interface Alarm {
    timer: ReturnType<typeof setTimeout>
    resolve: () => void
    reject: (reason: unknown) => void
}

export function createRequestAlarm(signal: AbortSignal): (ms: number) => Promise<void> {
    const pending = new Map<number, Alarm>()
    let sequence = 0
    let worker: Worker | undefined
    let disabled = false

    function release() {
        disabled = true
        if (!worker) return
        worker.onmessage = worker.onmessageerror = worker.onerror = null
        worker.terminate()
        worker = undefined
    }

    function wake(id: number) {
        const alarm = pending.get(id)
        if (!alarm) return
        pending.delete(id)
        clearTimeout(alarm.timer)
        alarm.resolve()
    }

    if (!signal.aborted) signal.addEventListener('abort', () => {
        release()
        for (const alarm of pending.values()) {
            clearTimeout(alarm.timer)
            alarm.reject(signal.reason)
        }
        pending.clear()
    }, {once: true})

    return async ms => {
        signal.throwIfAborted()
        if (!Number.isFinite(ms) || ms > 2_147_483_647) throw new RangeError('等待时长无效')
        if (ms <= 0) return
        const id = ++sequence
        const duration = Math.ceil(ms)
        return new Promise<void>((resolve, reject) => {
            pending.set(id, {timer: setTimeout(() => wake(id), duration), resolve, reject})
            if (disabled || typeof Worker === 'undefined') return
            try {
                if (!worker) {
                    worker = new Worker(new URL('./request-alarm.worker.ts', import.meta.url), {type: 'module'})
                    worker.onmessage = ({data}) => {
                        if (Number.isSafeInteger(data) && data > 0 && data <= sequence) wake(data)
                        else release()
                    }
                    worker.onerror = event => {
                        event.preventDefault()
                        release()
                    }
                    worker.onmessageerror = release
                }
                worker.postMessage({id, ms: duration})
            } catch {
                release()
            }
        })
    }
}
