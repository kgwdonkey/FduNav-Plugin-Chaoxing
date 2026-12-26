import type {SchoolClient} from './services.ts'
import manifest from '../plugin.json' with {type: 'json'}
import {itemKey, type Actions, type Course, type ViewState} from './model.ts'
import {matchCourses} from './inbox-courses.ts'
import {catalogUrl, detailUrl} from './parser.ts'
import {type Batch, readMessages, readSemester, WindowClosed} from './reader.ts'
import {createReadPool} from './read-pool.ts'
import {type Cache, cacheData, cacheKey, digest, emptyCache, emptyInbox, initialState, loadCache, withoutLinks} from './cache.ts'
import {localInbox} from './local-inbox.ts'
import {studyCache} from './study-cache.ts'
import {addTodos} from './todos.ts'

const loginUrl = 'https://passport2.chaoxing.com/login?refer=' + encodeURIComponent(catalogUrl)
const returnUrl = catalogUrl.split('?')[0]

export function controller(client: SchoolClient, render: (state: ViewState, progressOnly?: boolean) => void) {
    let state = initialState()
    let sessionId = ''
    let requests: {lifetime: AbortController; pool: ReturnType<typeof createReadPool>} | undefined
    let loadedSession = ''
    let owner: {username: string; identity: string} | undefined
    const complete = new Set<Batch['kind']>()
    let key = ''
    let saved: Cache | null = null
    let retryCache = false
    let scope = ''
    let inboxStore = localInbox(client, '')
    const inboxRoster = new Map<string, Omit<Course, 'url'>>()
    const blockedStats = new Set<string>()
    let studies = studyCache(client.storage, '')
    let readQueue = Promise.resolve()
    let autoPaused = false
    let lastSyncEnd = 0
    let operation: AbortController | undefined
    let disposed = false

    function update(change: Partial<ViewState>) {
        state = {...state, ...change}
        if (!disposed) render(state)
    }

    function progress(message: string) {
        state = {...state, message}
        if (!disposed) render(state, true)
    }

    function closeSession() {
        const current = sessionId
        sessionId = ''
        loadedSession = ''
        requests?.lifetime.abort()
        requests = undefined
        complete.clear()
        inboxRoster.clear()
        blockedStats.clear()
        lastSyncEnd = 0
        if (current) void client.browser.close(current).catch(() => undefined)
    }

    function bind(scopeKey: string) {
        if (scope !== scopeKey) inboxRoster.clear()
        scope = scopeKey
        inboxStore = localInbox(client, scope)
        studies = studyCache(client.storage, scope)
    }

    function enqueue(work: () => Promise<void>) {
        const next = readQueue.then(work)
        readQueue = next.catch(() => undefined)
        return next
    }

    async function account() {
        const result = await client.call('accounts.getState')
        if (!result.ok) throw new Error('无法确认 FduNav 账号状态。')
        const {username, status, lastLogin} = result.data
        return {username: status === 'signed-in' ? username ?? '' : '', identity: JSON.stringify([username, status, lastLogin])}
    }

    async function identify(current: Awaited<ReturnType<typeof account>>) {
        key = current.username ? await cacheKey(current.username) : ''
        owner = current
    }

    function resetAccount() {
        closeSession()
        bind('')
        owner = undefined
        key = ''
        saved = null
        retryCache = false
    }

    async function checkAccount() {
        const current = disposed ? undefined : await account()
        if (disposed || !owner || current?.identity !== owner.identity) {
            resetAccount()
            update({...initialState(), busy: operation ? 'save' : null})
            throw new Error('FduNav 账号已变化，请重新打开学习通。')
        }
    }

    async function restore() {
        if (state.busy || disposed) return
        const current = await account().catch(() => undefined)
        if (state.busy || disposed || !retryCache && current && current.identity === owner?.identity) return
        resetAccount()
        if (!current) {
            update({...initialState(), error: true, message: '无法确认 FduNav 账号状态，请重试。'})
            return
        }
        update({...initialState(), busy: 'save'})
        try {
            await identify(current)
            saved = key ? await loadCache(client.storage, key) : null
            await checkAccount()
            if (saved) {
                const {scope: cachedScope, ...results} = saved
                if (cachedScope) bind(cachedScope)
                update(results)
            }
            update({busy: null})
        } catch {
            closeSession()
            retryCache = true
            update({...initialState(), error: true, message: '无法读取当前账号的本地缓存，请重新同步。'})
        }
    }

    async function run(busy: NonNullable<ViewState['busy']>, work: (signal: AbortSignal) => Promise<void>) {
        if (state.busy || disposed) return
        const request = new AbortController()
        operation = request
        update({busy, message: '', error: false})
        try {
            if (busy === 'login' && !owner) await identify(await account())
            await checkAccount()
            request.signal.throwIfAborted()
            await work(request.signal)
        } catch (error) {
            if (error instanceof WindowClosed || state.busy === 'login') {
                closeSession()
                update({...emptyInbox(), items: withoutLinks(state.items), connected: false})
            }
            if (request.signal.aborted) update({message: '已取消同步。'})
            else update({error: true, message: error instanceof Error && /^(?:[\u3400-\u9fff]|FduNav)/.test(error.message)
                && !/https?:|[?&=]/i.test(error.message) ? error.message : '操作失败，请重试。'})
        } finally {
            request.abort()
            operation = undefined
            update({busy: null})
            await restore()
        }
    }

    async function commit(change: Partial<ViewState>, onCacheFailure?: () => void) {
        const updated = {...state, ...change}
        if (key) {
            if (retryCache) throw new Error('尚未读取本机缓存，请重试后再保存。')
            const next = cacheData(updated, saved)
            if (scope && updated.semester) next.scope = scope
            try {
                await client.storage.set(key, next)
            } catch {
                if (!onCacheFailure) throw new Error('本地缓存写入失败，请检查插件存储。')
                onCacheFailure()
            }
            await checkAccount()
            saved = next
        }
        update(change)
    }

    async function receiveInbox(data: Awaited<ReturnType<typeof readMessages>>, signal: AbortSignal) {
        await enqueue(async () => {
            signal.throwIfAborted()
            const incoming = data.messages ?? state.messages
            const merged = await inboxStore.merge(incoming).catch(() => null)
            const result = matchCourses(merged ?? incoming, [...inboxRoster.values()])
            const preferences = await inboxStore.preferences(result.courses).catch(() => null)
            await checkAccount()
            signal.throwIfAborted()
            const warning = !merged ? '无法恢复本机已读记录，当前显示平台数据。'
                : !preferences ? '无法载入拒收设置。' : inboxStore.archiveFailed
                    ? '部分本机副本无法打开，已读标记仍可使用。' : data.inboxWarning
            update({...data, messages: result.messages, inboxCourses: preferences ?? result.courses, inboxWarning: warning})
        })
    }

    async function sync(signal: AbortSignal, mode: 'login' | 'manual' | 'incremental' | 'auto') {
        if (!sessionId || !requests) throw new WindowClosed()
        autoPaused = false
        update({busy: 'read', connected: true})
        const started = performance.now()
        const interrupted = new AbortController()
        const active = AbortSignal.any([signal, interrupted.signal])
        const {pool} = requests
        const inboxTask = readMessages(client.net, sessionId, active, progress, pool).catch(error => {
            interrupted.abort(error)
            return null
        })
        const applyInbox = async () => {
            const inbox = await inboxTask
            active.throwIfAborted()
            if (!inbox) throw new WindowClosed()
            await checkAccount()
            await receiveInbox(inbox, active)
        }
        await checkAccount()
        active.throwIfAborted()
        const recent = state.learningSyncedAt && Date.now() - Date.parse(state.learningSyncedAt) < 30 * 60_000
        let inboxApplied = false
        let cacheFailed = false
        const publish = (change: Partial<ViewState>) => commit(change, () => { cacheFailed = true })
        const batches = readSemester(client.net, sessionId, active, progress, {
            pool,
            courseNodes: manifest.hostPermissions.includes('https://mooc1-api.chaoxing.com'),
            jobLists: manifest.hostPermissions.includes('https://mooc1-api.chaoxing.com'),
            blockedStats,
            includeInboxRoster: true,
            skipLearningFor: mode === 'auto' && recent ? state.semester : undefined,
            previous: mode === 'manual' ? undefined : (course, semester) =>
                studies.previous(course, semester).catch(() => []),
            save: async (course, semester, sections) => {
                signal.throwIfAborted()
                await checkAccount()
                await studies.save(course, semester, sections).catch(() => { cacheFailed = true })
            },
            preview(learning, knowledgeCount, lockedCount) {
                if (!signal.aborted && !state.learningSyncedAt && !disposed) update({learning, knowledgeCount, lockedCount})
            }
        })
        try {
            for await (const batch of batches) {
                await checkAccount()
                signal.throwIfAborted()
                const {semester, courseCount, syncedAt, warning} = batch
                const keep = warning && complete.has(batch.kind)
                const retained = '保留上次完整结果。' + warning
                if (batch.kind === 'homework') {
                    const same = loadedSession === sessionId && semester === state.semester
                    const nextScope = batch.student ? await digest(JSON.stringify([owner?.username || null, batch.student])) : ''
                    if (same && scope && nextScope && scope !== nextScope) throw new WindowClosed()
                    if (!same || nextScope && scope !== nextScope) bind(nextScope)
                    if (batch.historyAvailable) inboxRoster.clear()
                    for (const course of batch.courses) inboxRoster.set(course.courseId + ':' + course.classId, course)
                    await applyInbox()
                    inboxApplied = true
                    const keys = new Set(batch.items.filter(item => item.status === 'pending').map(itemKey))
                    const handled = same ? state.handled.filter(id => keys.has(id)) : []
                    if (!same) {
                        complete.clear()
                        saved = null
                    }
                    if (same && keep) {
                        await publish({warning: retained})
                    } else {
                        await publish({
                            ...(!same ? emptyCache() : {}), semester, courseCount, items: batch.items, handled, warning,
                            syncedAt: warning && !batch.items.length ? null : syncedAt
                        })
                    }
                    loadedSession = sessionId
                } else if (batch.kind === 'exam') {
                    await publish(keep ? {examWarning: retained} : {
                        exams: batch.exams, examWarning: warning, examSyncedAt: warning && !batch.exams.length ? null : syncedAt
                    })
                } else {
                    const summary = batch.statsSummary + '\n本轮用时 ' + ((performance.now() - started) / 1000).toFixed(1) +
                        ' 秒 · 查询卡片 ' + batch.cardQueries + ' 次 · 复用 ' + batch.reusedCount + ' 节'
                    await publish(keep ?
                        {learningWarning: retained, statsSummary: '列表沿用上次完整结果。本轮' + summary} : {
                        learning: batch.learning, learningWarning: warning,
                        statsSummary: summary,
                        knowledgeCount: batch.knowledgeCount, lockedCount: batch.lockedCount,
                        learningSyncedAt: warning && !batch.learning.length ? null : syncedAt
                    })
                }
                if (!warning) complete.add(batch.kind)
            }
        } catch (error) {
            if (!inboxApplied && !active.aborted && !(error instanceof WindowClosed) && sessionId && loadedSession === sessionId) {
                await applyInbox()
            }
            if (!state.learningSyncedAt && state.learning.length) update({learningWarning: '知识点同步已中断，仅显示已读取的部分。'})
            throw error
        }
        signal.throwIfAborted()
        if (!state.syncedAt && !state.examSyncedAt && !state.learningSyncedAt) {
            throw new Error(state.warning || state.examWarning || state.learningWarning || '学习通未返回可用的课程数据。')
        }
        lastSyncEnd = Date.now()
        update({message: cacheFailed ? '部分本地缓存未能保存，当前结果仍可查看，重启后请重新同步。' : ''})
    }

    const actions: Actions = {
        login: () => run('login', async signal => {
            if (!client.browser.waitForReturn) throw new Error('请更新 FduNav 以使用交互网页登录。')
            closeSession()
            bind('')
            saved = null
            retryCache = false
            update({...emptyCache(), ...emptyInbox(), connected: false,
                message: '请在超星窗口完成登录，随后会自动同步。'})
            const opened = await client.browser.open({
                url: loginUrl, title: '超星学习通 · 登录', allowedOrigins: manifest.hostPermissions
            }, signal)
            sessionId = opened.sessionId
            const lifetime = new AbortController()
            requests = {lifetime, pool: createReadPool(lifetime.signal)}
            signal.throwIfAborted()
            await client.browser.waitForReturn(sessionId, returnUrl, signal).catch(error => {
                if (error instanceof Error && /超时/.test(error.message)) throw new Error('登录已超时，请重新登录。')
                if (error instanceof Error && /窗口已关闭|窗口不存在/.test(error.message)) {
                    throw new Error('登录窗口已关闭，尚未返回课程页。')
                }
                throw new Error('桌面端未能接收超星登录结果，请重新登录。')
            })
            signal.throwIfAborted()
            await checkAccount()
            await sync(signal, 'login')
        }),
        read: force => run('read', signal => sync(signal, force ? 'manual' : 'incremental')),
        cancel: () => {
            if (state.busy !== 'read' && state.busy !== 'login') return
            autoPaused = true
            operation?.abort()
            if (state.busy === 'login') closeSession()
        },
        disconnect: () => run('save', async () => {
            closeSession()
            update({...emptyInbox(), connected: false, items: withoutLinks(state.items), message: '已断开学习通登录。'})
        }),
        clear: () => run('save', async () => {
            const unverified = !scope
            await enqueue(async () => {
                await checkAccount()
                await inboxStore.clear()
                await studies.clear()
                inboxRoster.clear()
                complete.clear()
            })
            await commit({...emptyCache(), ...emptyInbox(), message: unverified ?
                '已清除课程缓存和本次标记。旧记录归属未确认，请登录对应学习通账号后再清理通知和章节。' :
                '已清除学习通缓存和本地标记。'})
        }),
        toggleCourse: courseKey => enqueue(async () => {
            const course = state.inboxCourses.find(row => row.key === courseKey)
            if (!course || !sessionId || !state.connected || disposed) return
            const session = sessionId
            const store = inboxStore
            try {
                await checkAccount()
                if (session !== sessionId || store !== inboxStore) return
                const muted = await store.toggle(course)
                if (session !== sessionId || store !== inboxStore || disposed) return
                update({inboxCourses: state.inboxCourses.map(row => row.key === courseKey ? {...row, muted} : row),
                    ...(!scope ? {inboxWarning: '未能确认学习通账号，拒收设置仅对本次登录有效。'} : {})})
            } catch {
                if (session === sessionId && store === inboxStore && !disposed) {
                    update({inboxWarning: '拒收设置保存失败，请重试。'})
                }
            }
        }),
        markRead: id => enqueue(async () => {
            const item = state.messages.find(row => row.id === id)
            if (!item || item.localOnly || !sessionId || !state.connected || disposed) return
            const session = sessionId
            const store = inboxStore
            try {
                await checkAccount()
                if (session !== sessionId || store !== inboxStore) return
                await store.mark(item)
                if (session !== sessionId || store !== inboxStore || disposed) return
                const warning = !scope ? '未能确认学习通账号，已读状态仅保留在本次登录中。'
                    : store.archiveFailed ? '已读状态已保存。系统安全存储不可用或空间不足，副本未完整留存。' : state.inboxWarning
                update({messages: state.messages.map(row => row.id === id ? {...row, localRead: true} : row), inboxWarning: warning})
            } catch {
                if (session === sessionId && store === inboxStore && !disposed) {
                    update({inboxWarning: '无法完整保存本机已读记录或副本。请检查系统安全存储。'})
                }
            }
        }),
        setUrgentDays: days => run('save', async () => {
            if (Number.isInteger(days) && days >= 0 && days <= 30) await commit({urgentDays: days})
        }),
        toggleHandled: item => run('save', async () => {
            if (!state.items.includes(item) || item.status !== 'pending') return
            const id = itemKey(item)
            const handled = new Set(state.handled)
            if (!handled.delete(id)) handled.add(id)
            await commit({handled: [...handled]})
        }),
        syncTodos: item => run('todos', async () => {
            if (!owner?.username) throw new Error('请先登录 FduNav 再同步待办。')
            if (sessionId && loadedSession !== sessionId) throw new Error('请先完成本次登录的课程同步。')
            if (item && !state.items.includes(item)) return
            const message = await addTodos(client, item ? [item] : state.items, state.handled, checkAccount)
            update({message})
        }),
        open: item => run('save', async () => {
            const url = item.url && state.items.includes(item) && detailUrl(item.url)
            if (!url || !sessionId) throw new Error('请重新读取作业以取得原页地址。')
            await client.browser.open({url, sessionId}).catch(error => {
                if (error instanceof Error && /窗口不存在|窗口已关闭/.test(error.message)) throw new WindowClosed()
                throw new Error('无法打开作业原页，请重新读取后再试。')
            })
            update({message: '已在学习通窗口打开原页。'})
        })
    }
    async function resume() {
        await restore()
        const hasResults = state.syncedAt || state.examSyncedAt || state.learningSyncedAt || state.inboxSyncedAt
        if (sessionId && hasResults && !state.busy && !autoPaused && !state.error && Date.now() - lastSyncEnd >= 5 * 60_000) {
            void run('read', signal => sync(signal, 'auto'))
        }
    }

    return {
        actions, restore, resume, get state() { return state }, dispose() {
            disposed = true
            operation?.abort()
            closeSession()
        }
    }
}
