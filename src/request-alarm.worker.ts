self.onmessage = ({data}: MessageEvent<{id: number, ms: number}>) => {
    const {id, ms} = data
    if (Number.isSafeInteger(id) && id > 0 && Number.isInteger(ms) && ms > 0 && ms <= 2_147_483_647) {
        setTimeout(() => self.postMessage(id), ms)
    }
}

export {}
