import type {SchoolClient} from './services.ts'
import {digest} from './cache.ts'
import type {InboxMessage} from './model.ts'

type Storage = SchoolClient['storage']

export function createInboxReadStore(storage: Storage, accountScope: string) {
    let saved: Set<string> | undefined
    let name = ''
    let queue = Promise.resolve()

    function serialize<T>(work: () => Promise<T>) {
        const result = queue.then(work)
        queue = result.then(() => undefined, () => undefined)
        return result
    }

    async function storageKey() {
        if (!name) name = 'inbox.read.v1.' + await digest(accountScope)
        return name
    }

    async function fingerprint(id: string) {
        if (!id) throw new Error('缺少通知标识，无法保存已读状态。')
        return digest(accountScope + '\0' + id)
    }

    async function remember(hashes: string[]) {
        if (!saved) {
            const entries = accountScope ? await storage.get(await storageKey()) : null
            if (entries != null && (!Array.isArray(entries) ||
                !entries.every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)))) {
                throw new Error('收件箱已读记录损坏，请清除本地记录后重试。')
            }
            saved = new Set<string>(entries ?? [])
        }
        const current = saved
        if (hashes.some(hash => !current.has(hash))) {
            const next = new Set([...current, ...hashes])
            if (accountScope) await storage.set(await storageKey(), [...next])
            saved = next
        }
        return saved
    }

    return {
        merge(messages: InboxMessage[]): Promise<InboxMessage[]> {
            return serialize(async () => {
                const hashes = await Promise.all(messages.map(item => fingerprint(item.id)))
                const read = await remember(hashes.filter((_, index) => messages[index].read === true))
                return messages.map((item, index) => ({
                    ...item, localRead: item.read !== true && read.has(hashes[index])
                }))
            })
        },
        mark({id}: InboxMessage): Promise<void> {
            return serialize(async () => {
                await remember([await fingerprint(id)])
            })
        },
        clear(): Promise<void> {
            return serialize(async () => {
                if (accountScope) await storage.delete(await storageKey())
                saved = new Set()
            })
        }
    }
}
