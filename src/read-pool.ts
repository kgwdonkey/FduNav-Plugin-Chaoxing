import {createRequestAlarm} from './request-alarm.ts'

export const maxRequests = 6

export function createReadPool(lifetime: AbortSignal, delay?: () => Promise<void>) {
    const starts: number[] = []
    const waiting: Array<() => void> = []
    const wait = createRequestAlarm(lifetime)
    let inFlight = 0

    return async function run<T>(signal: AbortSignal, send: () => Promise<T>): Promise<T> {
        if (signal !== lifetime) signal = AbortSignal.any([signal, lifetime])
        signal.throwIfAborted()
        if (inFlight < maxRequests) inFlight++
        else await new Promise<void>((resolve, reject) => {
            const cancel = () => {
                const index = waiting.indexOf(enter)
                if (index >= 0) waiting.splice(index, 1)
                reject(signal.reason)
            }
            function enter() {
                signal.removeEventListener('abort', cancel)
                resolve()
            }
            signal.addEventListener('abort', cancel, {once: true})
            waiting.push(enter)
        })
        try {
            signal.throwIfAborted()
            if (delay) await delay()
            else {
                while (starts.length >= maxRequests) {
                    const remaining = 1000 - (performance.now() - starts[0])
                    if (remaining > 0) {
                        await wait(Math.ceil(remaining), signal)
                        signal.throwIfAborted()
                    } else starts.shift()
                }
                starts.push(performance.now())
            }
            signal.throwIfAborted()
            return await send()
        } finally {
            const next = waiting.shift()
            if (next) next()
            else inFlight--
        }
    }
}
