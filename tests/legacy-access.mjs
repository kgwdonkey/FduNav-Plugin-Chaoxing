import {MessageChannel} from 'node:worker_threads'
import {createPluginAccess as sessions} from '@host/plugin-access'
import {PluginConnection} from '@sdk/connection'
import {legacyPage} from '@sdk/legacy-api'
import {portTransport} from '@sdk/transport'

export function createPluginAccess(accounts, forum, _db, current) {
    const service = sessions(accounts, forum, current)
    const links = new WeakMap()
    return {
        ...service,
        async invoke(id, action, input, parent) {
            const manifest = current(id)
            if (!links.has(parent)) links.set(parent, new Map())
            const connections = links.get(parent)
            if (connections.has(manifest)) return connections.get(manifest).request('access', [action, input])
            const {port1, port2} = new MessageChannel()
            legacyPage(manifest, 'plugin.test', portTransport(port1), async (method, [name, data]) => {
                if (method !== 'session') throw new Error('不应调用其他宿主服务')
                return {ok: true, data: await service.invoke(id, name, data, parent)}
            }, () => {}, () => {})
            const client = new PluginConnection(portTransport(port2), () => {}, () => {})
            connections.set(manifest, client)
            client.signal('ready')
            return client.request('access', [action, input])
        }
    }
}
