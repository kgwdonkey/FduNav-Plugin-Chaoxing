import type {PluginClient} from '@host/plugin-sdk'
import type {Course} from './model.ts'
import type {SectionSnapshot} from './learning.ts'
import {validLearning} from './cache.ts'

type Storage = Pick<PluginClient['storage'], 'get' | 'set' | 'delete'>

interface StudyRecord {
    semester: string
    courses: Record<string, SectionSnapshot[]>
}

function courseKey(course: Course) {
    return course.courseId + ':' + course.classId
}

function validSection(section: SectionSnapshot, course: Course) {
    return section && typeof section.knowledgeId === 'string' && /^\d{1,32}$/.test(section.knowledgeId)
        && typeof section.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(section.fingerprint)
        && Number.isSafeInteger(section.checkedAt) && section.checkedAt > 0 && section.checkedAt <= Date.now()
        && Array.isArray(section.items) && section.items.every(item => validLearning(item)
            && item.knowledgeId === section.knowledgeId && item.classId === course.classId && item.courseId === course.courseId)
}

export function studyCache(storage: Storage, scope: string) {
    const key = 'sections.v1.' + scope
    let cache: StudyRecord | undefined
    async function init(semester: string) {
        if (!cache && scope) {
            const data = await storage.get<StudyRecord>(key)
            if (data && data.semester === semester && data.courses && typeof data.courses === 'object' &&
                !Array.isArray(data.courses)) cache = data
        }
        if (!cache || cache.semester !== semester) cache = {semester, courses: {}}
    }
    return {
        async previous(course: Course, semester: string) {
            await init(semester)
            const group = cache?.courses[courseKey(course)]
            return Array.isArray(group) ? group.filter(section => validSection(section, course)) : []
        },
        async save(course: Course, semester: string, sections: SectionSnapshot[]) {
            await init(semester)
            if (!cache) return
            cache.courses[courseKey(course)] = sections
            if (scope) await storage.set(key, cache)
        },
        async clear() {
            cache = undefined
            if (scope) await storage.delete(key)
        }
    }
}
