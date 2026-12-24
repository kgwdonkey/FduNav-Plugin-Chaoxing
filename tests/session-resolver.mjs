export async function resolveTarget(url, signal) {
    signal.throwIfAborted()
    if (url.protocol !== 'https:' || url.port !== process.env.FDUNAV_FIXTURE_PORT ||
        !['login.fdunav.test', 'portal.fdunav.test'].includes(url.hostname)) throw new Error('不是测试站点')
    return '127.0.0.1'
}
