interface Score {
    score?: string | null
    maxScore?: string | null
    scoreHidden?: boolean
}

export function scoreHidden(fields: Record<string, unknown>) {
    const flag = fields.allowScore
    return flag === 0 || flag === '0' || flag === false || flag === 'false' ||
        /未公布|不公开|不可见|不显示|不允许查看|隐藏/.test(String(fields.scoreStr ?? ''))
}

const value = /^\s*(\d{1,6}(?:\.\d{1,6})?)\s*分?\s*$/
const maximum = /(?:满分|总分|分值)\s*[:：]?\s*(\d{1,6}(?:\.\d{1,6})?)(?![\d.]|\s*(?:分钟|题|[%％]))/u
const total = /共计?\s*(\d{1,6}(?:\.\d{1,6})?)\s*分(?!钟)/u
const earned = /(?:得分|成绩|分数)\s*[:：]?\s*(\d{1,6}(?:\.\d{1,6})?)(?![\d.]|\s*(?:分钟|题|[%％]))/u
const pair = /^(?:(?:得分|成绩|分数)\s*[:：]?\s*)?(\d{1,6}(?:\.\d{1,6})?)\s*分?\s*[\/／]\s*(?:满分\s*[:：]?\s*)?(\d{1,6}(?:\.\d{1,6})?)\s*分?$/

export function parseScore(score: string | null, maxScore?: string | null) {
    const text = score?.trim() ?? ''
    const max = maxScore?.trim() ?? ''
    const both = pair.exec(text)
    const points = both?.[1] ?? value.exec(text)?.[1] ?? earned.exec(text)?.[1] ??
        /^(\d{1,6}(?:\.\d{1,6})?)\s*分?\s*[(（,，]?\s*(?:满分|总分)/.exec(text)?.[1]
    const full = both?.[2] ?? maximum.exec(text)?.[1] ?? maximum.exec(max)?.[1] ?? value.exec(max)?.[1] ??
        total.exec(text)?.[1] ?? total.exec(max)?.[1]
    return {score: points ? String(Number(points)) : null, maxScore: full ? String(Number(full)) : null}
}

export function scoreLabel(item: Score) {
    const {score, maxScore} = parseScore(item.scoreHidden ? null : item.score ?? null, item.maxScore)
    if (score === null) {
        if (!item.scoreHidden && item.score && /^(?:优秀|良好|合格|不合格|及格|不及格|通过|未通过)$/.test(item.score)) return item.score
        return maxScore ? '满分 ' + maxScore + '分' : '—'
    }
    return score + '分 / ' + (maxScore ? maxScore + '分' : '满分未知')
}
