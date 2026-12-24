import assert from 'node:assert/strict'
import test from 'node:test'
import {itemKey} from '../src/model.ts'
import {canSync, courseKey, daysLeft, groupAssignments} from '../src/classification.ts'

const now = Date.parse('2026-12-23T15:59:00Z')
const base = {
    id: '1', classId: '10', courseId: '20', courseName: '高等数学', title: '练习 ONE',
    status: 'pending', deadline: null, assignedAt: null, score: null, statusText: '未交', url: null
}
const today = {...base, id: '2', deadline: '2026-12-23T15:59:59Z'}
const tomorrow = {...base, id: '3', deadline: '2026-12-23T16:00:00Z'}
const overdue = {...base, id: '4', deadline: new Date(now).toISOString()}
const marked = {...base, id: '5'}
const handled = new Set([itemKey(marked), itemKey(overdue)])
const group = (items, section = 'all', days = 0, filters = {}) =>
    groupAssignments(items, handled, now, days, {section, query: '', course: '', ...filters})
        .map(({section, rows}) => [section, rows.map(item => item.id)])

test('临期按北京时间的日历日期计算，0 天仅含当天，组内按截止时间排序且无截止时间排末尾', () => {
    assert.equal(daysLeft(today.deadline, now), 0)
    assert.equal(daysLeft(tomorrow.deadline, now), 1)
    assert.deepEqual(group([base, tomorrow, today]), [['urgent', ['2']], ['pending', ['3', '1']]])
    assert.deepEqual(group([base, tomorrow, today], 'urgent', 1), [['urgent', ['2', '3']]])
})

test('仅同步未标记且未逾期的未交作业，截止瞬间按逾期处理', () => {
    for (const item of [base, today, tomorrow]) assert.ok(canSync(item, handled, now))
    for (const item of [overdue, marked, {...base, status: 'unknown'}, {...base, status: 'submitted'},
        {...base, status: 'completed'}]) assert.equal(canSync(item, handled, now), false)
    assert.deepEqual(group([overdue, marked], 'current'), [['handled', ['5']]])
    assert.deepEqual(group([overdue, marked], 'overdue'), [['overdue', ['4']]])
})

test('平台状态优先于日期和本地标记', () => {
    for (const status of ['submitted', 'completed', 'unknown']) {
        assert.deepEqual(group([{...overdue, status}]), [[status, ['4']]])
    }
})

test('按课程和班级隔离同号作业，课程筛选可叠加课程名和不区分大小写的标题搜索', () => {
    const other = {...marked, classId: '11', courseName: '课程二'}
    assert.ok(canSync(other, handled, now))
    const course = courseKey(other)
    for (const query of [' one  ', '课程二']) {
        assert.deepEqual(group([marked, other], 'all', 3, {course, query}), [['pending', ['5']]])
    }
    assert.deepEqual(group([marked, other], 'all', 3, {course, query: '高等数学'}), [])
})
