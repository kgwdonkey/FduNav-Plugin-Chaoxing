import {connectPlugin} from '@host/plugin-sdk'
import {commands, type Reply} from './commands.ts'
import {failed, mount} from './page.ts'
import {authorize, consume} from './tickets.ts'

async function start() {
    let background: ReturnType<typeof commands>
    const client = await connectPlugin({commands: {homework: (ticket, name, value) => {
        if (!consume(sessionStorage, ticket)) throw new Error('请从学习通页面操作。')
        return background.invoke(name, value)
    }}})
    if (client.surface === 'operations') {
        background = commands(client)
        window.addEventListener('pagehide', background.dispose, {once: true})
        client.ready()
        return
    }
    client.ready()
    mount((name, value) => authorize(sessionStorage, ticket => client.runCommand<Reply>('homework', ticket, name, value)))
    const theme = await client.call('accounts.getTheme').catch(() => null)
    if (theme?.ok && (theme.data === 'dark' || theme.data === 'light')) document.documentElement.style.colorScheme = theme.data
}

void start().catch(failed)
