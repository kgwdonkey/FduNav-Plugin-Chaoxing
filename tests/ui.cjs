const assert = require('node:assert/strict')
const {mkdtempDisposableSync, mkdirSync, writeFileSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join, resolve} = require('node:path')
const root = resolve(__dirname, '..')

function fixture(createView) {
    Date.now = () => Date.parse('2026-12-23T06:00:00Z')
    const task = (id, courseName, title, deadline, status = 'pending', statusText = '未交') => ({
        id, courseName, title, deadline, status, statusText, courseId: courseName, classId: '1',
        assignedAt: '2026-12-18T02:00:00Z', url: 'https://example.invalid', score: null
    })
    const snapshot = {
        syncedAt: '2026-12-23T05:55:00Z', semester: '2026 年秋季学期', courseCount: 4,
        items: [
            task('1', '高等数学', '第十二周习题 · 多元函数微分法', '2026-12-23T15:59:00Z'),
            task('2', '程序设计基础', '实验六 · 排序算法的实现与比较', '2026-12-25T08:00:00Z'),
            task('3', '大学物理', '光学实验报告', '2026-12-28T12:00:00Z'),
            task('4', '中国古代文学', '唐诗选读 · 读书札记', null),
            task('5', '大学物理', '第一次课堂练习', '2026-12-01T14:00:00Z'),
            {...task('6', '高等数学', '第十周习题', null, 'completed', '已完成'), score: '36', maxScore: '40'},
            task('7', '程序设计基础', '网页结构与表单设计', null, 'unknown', '其他')
        ]
    }
    const course = courseName => ({courseId: courseName, classId: '1', courseName})
    const exam = (id, name, title, status, statusText, startAt = null, endAt = null, score = null, maxScore = null) =>
        ({...course(name), id, title, status, statusText, startAt, endAt, score, maxScore})
    const exams = [
        exam('1', '高等数学', '期末考试', 'pending', '未开始', '2027-01-05T01:00:00Z', '2027-01-05T03:00:00Z', null, '100'),
        exam('2', '高等数学', '期中考试', 'completed', '已完成', '2026-11-15T01:00:00Z', '2026-11-15T03:00:00Z', '36', '40'),
        exam('3', '大学物理', '光学阶段考核', 'active', '进行中', '2026-12-23T05:00:00Z', '2026-12-23T07:00:00Z'),
        exam('4', '程序设计基础', '综合测试', 'unknown', '未知')
    ]
    const unit = (kind, id, courseName, chapter, knowledgeName, title, status, progress = null) => ({
        ...course(courseName), id, kind, chapter, knowledgeId: id, knowledgeName, title, status, progress,
        statusText: {completed: '已完成', incomplete: '未完成', unknown: '未知'}[status]
    })
    const courseProgress = {completed: 2, total: 8}
    const period = {opensAt: '2026-12-21T16:30:00Z', closesAt: '2026-12-22T10:45:00Z'}
    const learning = [
        {...unit('video', '1', '高等数学', '第二章 · 导数与微分', '2.1 导数的概念', '从割线到切线', 'completed', 100),
            courseProgress, durationSeconds:804, watchedSeconds:865},
        {...unit('video', '2', '高等数学', '第二章 · 导数与微分', '2.2 求导法则', '复合函数的链式法则', 'incomplete', 65),
            ...period, nodeProgress: {completed: 1, total: 3}, durationSeconds:600, watchedSeconds:390},
        {...unit('video', '3', '高等数学', '第三章 · 微分中值定理', '3.1 罗尔定理', '定理的几何意义', 'unknown'),
            opensAt: period.opensAt},
        {...unit('video', '4', '大学物理', '第四章 · 波动光学', '4.1 光的干涉', '双缝实验', 'incomplete', 0),
            courseProgress: {completed: 0, total: 6}, opensAt: period.closesAt, closesAt: period.opensAt},
        {...unit('video', '5', '大学物理', '第四章 · 波动光学', '4.2 光的衍射', '单缝衍射', 'completed'),
            opensAt: 'invalid', closesAt: period.closesAt},
        {...unit('quiz', '6', '高等数学', '第二章 · 导数与微分', '2.1 导数的概念', '导数的定义', 'completed'),
            score: '36分', maxScore: '满分 40分', courseProgress, ...period},
        {...unit('quiz', '7', '高等数学', '第二章 · 导数与微分', '2.2 求导法则', '链式求导演练', 'incomplete'),
            bySection: true, nodeProgress: {completed: 1, total: 3}, statusText: '未完成（按本节任务）', closesAt: period.closesAt},
        {...unit('quiz', '8', '程序设计基础', '第六章 · 排序', '6.1 插入排序', '排序算法小测', 'unknown'),
            sectionComplete: true, courseProgress: {completed: 8, total: 8}}
    ]
    const examBatch = {exams, examSyncedAt: snapshot.syncedAt, examWarning: undefined}
    const learningBatch = {
        learning, learningSyncedAt: snapshot.syncedAt, learningWarning: undefined, knowledgeCount: 9, lockedCount: 2,
        statsSummary: '任务点明细 6 条 · 测验统计 2 条 · 补全 3 项状态 · 批量核对 1 个知识点'
    }
    const messages = [
        {id: 'm1', title: '本周答疑时间调整', sender: '林老师', source: '高等数学', kind: 'course', courseKey: 'math',
            sentAt: '2026-12-23T05:30:00Z', read: false, summary: false,
            content: '各位同学好，\n\n本周的答疑时间调整至周四下午三点，地点不变。请提前整理好本章习题中的问题。'},
        {id: 'm2', title: '光学实验报告提交安排', sender: '周老师', source: '大学物理', kind: 'homework', courseKey: 'physics',
            sentAt: '2026-12-22T08:20:00Z', read: true, summary: true,
            content: '请在本周五前整理好双缝干涉实验的数据，报告中请注明实验条件…'},
        {id: 'm3', title: '课程安排变更', sender: '', source: '', kind: 'other',
            sentAt: null, read: null, summary: false, content: ''},
        {id: 'm4', title: '期末考试范围', sender: '课程组', source: '程序设计基础', kind: 'exam', courseKey: 'cs',
            sentAt: '2026-12-22T02:00:00Z', read: false, summary: false, content: '考试范围为第一至第六章。'}
    ].map(item => Object.freeze(item))
    const inboxCourses = Object.entries({
        math: '高等数学', physics: '大学物理', safety: '大学生国家安全教育', cs: '程序设计基础', literature: '中国古代文学'
    }).map(([key, name]) => ({key, name, muted: false}))
    const safety = {
        id: 'm5', title: '第三单元学习安排', sender: '课程组', source: '通识教育中心', kind: 'course',
        courseKey: 'safety', sentAt: '2026-12-23T05:40:00Z', read: false, summary: false,
        content: '第三单元的学习资料已经发布。'
    }
    const inboxBatch = {messages, inboxCourses, inboxSyncedAt: snapshot.syncedAt, inboxWarning: undefined}
    const empty = {
        syncedAt: null, semester: '', courseCount: 0, items: [], handled: [], warning: undefined, knowledgeCount: 0, lockedCount: 0,
        messages: [], inboxCourses: [], inboxSyncedAt: null, inboxWarning: undefined,
        exams: [], examSyncedAt: null, examWarning: undefined, learning: [], learningSyncedAt: null, learningWarning: undefined
    }
    let state = {...empty, urgentDays: 3, connected: false, busy: null, message: '', error: false}
    const update = patch => {
        state = {...state, ...patch}
        render(state)
    }
    const read = force => {
        window.fullRead = force
        update({busy: 'read', connected: true, error: false, message: '正在读取作业 2 / 4 · 程序设计基础'})
    }
    function persist(change) {
        if (!window.deferNext) return change()
        window.deferNext = false
        return new Promise(resolve => {
            window.settle = success => {
                if (success) change()
                resolve()
            }
        })
    }
    window.readCalls = []
    const render = createView(document.getElementById('app'), {
        login: () => update({busy: 'login', connected: false, error: false, message: '请在超星窗口完成登录，随后会自动同步。'}),
        read,
        cancel: () => update({busy: null, message: '已取消同步。'}),
        setUrgentDays: urgentDays => update({urgentDays}),
        clear: () => update(empty),
        disconnect: () => update({connected: false}),
        markRead: id => {
            window.readCalls.push(id)
            return persist(() => update({messages: state.messages.map(item => item.id === id ? {...item, localRead: true} : item)}))
        },
        toggleCourse: key => persist(() => update({
            inboxCourses: state.inboxCourses.map(row => row.key === key ? {...row, muted: !row.muted} : row)
        })),
        syncTodos: item => persist(() => update({message: item ? 'single:' + item.id : 'batch'})),
        toggleHandled: item => update({handled: state.handled.length ? [] : [item.courseId + ':1:' + item.id]}),
        open: item => update({message: 'open:' + item.id})
    })
    window.signedIn = read
    window.endBackground = () => update({busy: null, message: ''})
    window.fail = () => update({busy: null, error: true, message: state.connected
        ? '未能获取本学期课程，请重试或重新登录。' : '登录已超时，请重新登录。'})
    const warning = '1 门课数据不完整。第 1 门课的截止时间 · 日期列表不完整。'
    window.loadPartial = () => update({
        ...snapshot, busy: null, message: '', error: false, warning,
        items: [{...snapshot.items[0], deadline: null, assignedAt: null, datesUnavailable: true}, snapshot.items[6]]
    })
    window.keepSnapshot = () => update({busy: null, error: true, message: '保留上次完整结果。' + warning})
    window.expire = () => update({
        busy: null, connected: false, error: true, message: '学习通会话已结束，请重新登录。',
        items: state.items.map(item => ({...item, url: null}))
    })
    window.loadSnapshot = () => update({
        ...snapshot, ...examBatch, ...learningBatch, ...inboxBatch, busy: null, error: false, connected: true, message: '', warning: undefined
    })
    window.injectNotice = () => update({messages: [{
        ...messages[0], content: '<img src="https://example.invalid/x"><a href="https://example.invalid">测试链接</a>'
    }]})
    window.onlyInbox = () => update({...empty, ...inboxBatch})
    window.courseInbox = () => update({...inboxBatch, messages: [safety, ...messages]})
    window.fullInbox = () => update({...inboxBatch, messages: Array.from({length: 250}, (_, n) =>
        ({...safety, id: 'notice-' + n, title: '第 ' + (n + 1) + ' 条通知'}))})
    window.learningPreview = () => update({...structuredClone(state), busy: 'read', knowledgeCount: 20, message: '正在读取知识点'})
    window.onlySafety = () => update({...inboxBatch, messages: [safety]})
    window.justCourses = () => update({...empty, inboxCourses})
    window.refreshInbox = () => update({
        ...inboxBatch, busy: null, message: '',
        messages: messages.map(item => ({
            ...item, localRead: window.readCalls.includes(item.id) || item.read === true, localOnly: item.id === 'm1',
            read: item.read === true ? false : item.read
        }))
    })
    window.inboxFailed = () => update({...empty, inboxWarning: '暂时无法同步收件箱。'})
    window.homeworkReady = () => update({...empty, ...snapshot, busy: 'read', message: '正在同步考试…'})
    window.examsReady = () => update({...examBatch, message: '正在同步知识点…'})
    window.videoReady = () => update({learning: [learning[0]], knowledgeCount: 1, learningSyncedAt: null})
    window.learningFailed = () => update({learning: [], learningWarning: '未能获取知识点。', busy: null, message: ''})
    window.partialLearning = () => update({learningWarning: '有 5 个知识点数据不完整'})
    window.jobRecords = () => update({learning: learning.map(item => item.id === '8' ?
        {...item, status:'completed', statusText:'已完成（任务点）'} : item), learningSyncedAt:'2026-12-23T05:58:00Z'})
    window.conflictingRecords = () => update({learning: learning.map(item => item.id === '8' ?
        {...item, statusConflict:true} : item), learningSyncedAt:'2026-12-23T05:59:00Z'})
    window.partialStatistics = () => update({
        statsSummary: '任务点明细 0 条 · 测验统计 9 条 · 补全 8 项状态 · 其中任务列表补全 2 项 · 卡片缺失 1 节 · 任务明细未提供数据（HTTP 403，HTML） · 1 项小测状态未识别\n本轮用时 8.4 秒 · 查询卡片 4 次 · 复用 6 节'
    })
    window.onlyExams = () => update({...empty, ...examBatch, warning: '未能获取作业。'})
    window.longList = () => update({...learningBatch, knowledgeCount: 180, lockedCount: 0, learning: Array.from({length: 180}, (_, index) => ({
        ...learning[0], id: String(index), title: '第 ' + (index + 1) + ' 讲'
    }))})
    window.injectTitle = () => update({items: state.items.map(item =>
        item.id === '7' ? {...item, title: '代码中的 <img src=x> 标签'} : item)})
    window.missingMaximum = () => update({items: state.items.map(item =>
        item.id === '6' ? {...item, score: '0', maxScore: null} : item)})
    render(state)
}

async function buildAndRun() {
    const {build} = await import('vite')
    const temp = mkdtempDisposableSync(join(tmpdir(), 'fdunav-chaoxing-ui-'))
    try {
        const native = process.argv.includes('--native')
        const entry = native ? '/src/native.ts' : '/src/main.ts'
        const main = join(root, entry).replaceAll('\\', '/')
        await build({
            root, mode: native ? 'native' : 'production', logLevel: 'error', build: {outDir: join(temp.path, 'dist')},
            plugins: [{
                name: 'ui-fixture', enforce: 'pre',
                resolveId: id => id === entry ? main : null,
                load: id => id === main ? "import {createView} from './view.ts';(" + fixture + ')(createView)' : null
            }]
        })
        const {sdk} = await import('../scripts/sdk.mjs')
        const electron = require('node:module').createRequire(join(process.env.FDUNAV_HOST || sdk, 'package.json'))('electron')
        require('node:child_process').execFileSync(electron, [__filename, temp.path],
            {windowsHide: true, stdio: 'inherit', timeout: 45_000})
    } finally {
        temp.remove()
    }
}

async function checkLearning({click, evaluate, shot, win, nativeTheme}) {
    const select = async (id, value) => evaluate(`
        const input = el('${id}')
        input.value = '${value}'
        input.dispatchEvent(new Event(input.type === 'search' ? 'input' : 'change'))
    `)
    const tab = async id => {
        await click('tab-' + id)
        assert.ok(await evaluate(`
            return el('tab-${id}').ariaPressed === 'true' && el('learning').checkVisibility() &&
                !['sync', 'single', 'open', 'handled'].some(name => el(name).checkVisibility()) &&
                !el('learningList').querySelector('button, input, a, video')
        `), '考试、视频和单元小测只提供查看功能')
    }
    await select('section', 'completed')
    assert.equal(await evaluate("return el('score').textContent"), '36分 / 40分')
    await shot('scores')
    await evaluate('window.missingMaximum()')
    assert.equal(await evaluate("return el('score').textContent"), '0分 / 满分未知')
    await evaluate('window.loadSnapshot()')
    await select('section', 'urgent')
    await select('section', 'current')
    assert.equal(await evaluate("return el('score').textContent"), '—')
    await tab('exam')
    assert.ok(await evaluate(`
        return !el('summary').textContent.includes('知识点') &&
            !el('learningList').querySelector('.learning-course-progress, .learning-window') &&
            el('learningList').textContent.includes('09:00') && el('learningList').textContent.includes('36分 / 40分') &&
            el('learningList').querySelectorAll('.learning-score').length === 2 &&
            el('learningList').querySelector('.learning-score').textContent === '满分 100分' &&
            el('learningSummary').textContent.includes('状态未知 1') && el('learningList').textContent.includes('考试时间未知')
    `))
    await shot('exams')
    await tab('video')
    assert.ok(await evaluate(`
        const rows = el('learningList')
        return ['高等数学','导数与微分','2.2 求导法则','复合函数的链式法则'].every(text => rows.textContent.includes(text)) &&
            el('learningSummary').textContent.includes('已完成 2 · 未完成 2 · 状态未知 1') &&
            !rows.querySelector('[data-status=unknown]').parentElement.querySelector('progress')
    `))
    assert.deepEqual(await evaluate("return [...el('learningList').querySelectorAll('progress')].map(n => n.value)"), [100, 65, 0])
    assert.deepEqual(await evaluate("return [...el('learningList').querySelectorAll('.learning-course-progress')].map(n => n.textContent)"),
        ['课程任务点 2 / 8', '课程任务点 0 / 6'])
    assert.ok(await evaluate(`
        const spans = el('learningList').querySelectorAll('.learning-window')
        const span = spans[0].textContent
        return spans.length === 1 && span.includes('章节开放（北京时间）') && !span.includes('截止') &&
            span.includes('00:30') && span.includes('18:45') &&
            spans[0].closest('.learning-row').querySelector('[data-status=incomplete]') !== null
    `), '仅双端明确、可解析且开始早于结束时显示北京时间，不根据开放时间判断完成状态')
    assert.deepEqual(await evaluate("return [...el('learningList').querySelectorAll('.learning-duration')].map(node => node.textContent)"),
        ['视频时长 13分24秒 · 累计观看 14分25秒','视频时长 10分 · 累计观看 6分30秒'])
    await shot('videos')
    await select('learningSearch', '求导法则')
    assert.ok(await evaluate(`
        return el('summary').textContent.includes('本学期已检测 9 个知识点（2 个未开放）') &&
            el('learningList').querySelector('.learning-course-progress').textContent === '课程任务点 2 / 8' &&
            el('learningList').textContent.includes('本节任务点 1 / 3') &&
            el('learningSummary').textContent.includes('匹配 1 / 5 项')
    `))
    await select('learningCourse', '大学物理:1')
    assert.ok(await evaluate("return el('learningEmpty').checkVisibility() && !el('learningSummary').textContent"))
    await click('learningClear')
    await select('learningStatus', 'unknown')
    assert.ok(await evaluate("return el('learningList').textContent.includes('罗尔定理') && !el('learningSummary').textContent.includes('未完成')"))
    await tab('quiz')
    assert.deepEqual(await evaluate("return [...el('learningList').querySelectorAll('.learning-score')].map(n => n.textContent)"),
        ['36分 / 40分'])
    assert.ok(await evaluate(`
        return el('summary').textContent.includes('2 个未开放') &&
            el('learningList').querySelectorAll('.learning-window').length === 1 &&
            el('learningList').querySelector('.learning-window').textContent.includes('18:45') &&
            el('learningList').textContent.includes('课程任务点 8 / 8') &&
            el('learningList').textContent.includes('本节任务点 1 / 3') &&
            el('learningList').textContent.includes('本节任务点已完成，小测状态待确认') &&
            el('learningList').textContent.includes('根据本节任务点推断') &&
            el('learningList').querySelector('[data-status=incomplete]').textContent === '未完成' &&
            el('learningSummary').textContent.includes('已完成 1 · 未完成 1 · 状态未知 1')
    `))
    await shot('quizzes')
    await evaluate('window.jobRecords()')
    assert.ok(await evaluate(`
        return el('learningList').textContent.includes('平台任务点状态，交卷记录待确认') &&
            el('learningSummary').textContent.includes('已完成 2') && !el('learningList').textContent.includes('已交卷')
    `))
    win.setContentSize(1180, 800)
    await shot('quiz-task-records')
    await evaluate('window.conflictingRecords()')
    assert.ok(await evaluate(`
        return el('learningList').textContent.includes('平台记录不一致，暂无法确认') &&
            !el('learningList').textContent.includes('本节任务点已完成，小测状态待确认') &&
            el('learningSummary').textContent.includes('状态未知 1')
    `))
    await shot('quiz-conflict')
    win.setContentSize(1180, 680)
    await evaluate('window.partialLearning()')
    assert.ok(await evaluate("return el('warning').checkVisibility() && el('read').checkVisibility() && el('login').hidden"),
        '有部分知识点缺失时保留刷新操作，不提示已登录用户重新扫码')
    await evaluate('window.loadSnapshot()')
    await tab('video')
    assert.equal(await evaluate("return el('learningStatus').value"), 'unknown')
    await select('learningStatus', '')
    nativeTheme.themeSource = 'dark'
    win.setContentSize(390, 720)
    await shot('videos-dark')
    await tab('quiz')
    await shot('quizzes-dark')
    win.setContentSize(320, 640)
    await shot('learning-window-narrow')
    assert.ok(await evaluate(`
        return [...el('learningList').querySelectorAll('.learning-course-progress, .learning-window')].every(node =>
            node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth)
    `), '窄屏课程任务点和开放时间不横向溢出')
    win.setContentSize(390, 720)
    await evaluate('window.partialStatistics()')
    await click('settings')
    await shot('settings-statistics')
    assert.ok(await evaluate(`
        return el('options').scrollWidth <= el('options').clientWidth &&
            el('statsSummary').textContent.includes('复用 6 节') &&
            el('statsSummary').textContent.includes('1 项小测状态未识别') && el('close').checkVisibility()
    `))
    await click('close')
    await evaluate('window.loadSnapshot()')
    await tab('exam')
    win.setContentSize(320, 380)
    await shot('exams-narrow')
    assert.ok(await evaluate(`
        return el('learningScroll').clientHeight > 0 && el('learningScroll').scrollWidth <= el('learningScroll').clientWidth &&
            [...el('views').querySelectorAll('button')].every(b => b.checkVisibility() && b.getBoundingClientRect().right <= innerWidth)
    `))
    nativeTheme.themeSource = 'light'
    win.setContentSize(1180, 680)
    await click('tab-homework')
    await evaluate('window.homeworkReady()')
    assert.ok(await evaluate("return el('list').checkVisibility() && el('cancel').checkVisibility() && el('sync').disabled"))
    await tab('exam')
    assert.ok(await evaluate("return el('learningEmpty').textContent.includes('正在同步') && !el('learningSummary').textContent"))
    await evaluate('window.examsReady()')
    assert.equal(await evaluate("return el('learningList').querySelectorAll('.learning-row').length"), 4)
    await tab('video')
    await evaluate('window.videoReady()')
    assert.ok(await evaluate("return el('summary').textContent.includes('同步中') && el('learningList').textContent.includes('从割线到切线')"))
    await tab('quiz')
    assert.ok(await evaluate("return el('learningEmpty').textContent.includes('同步中')"))
    await tab('video')
    await evaluate('window.learningFailed()')
    assert.ok(await evaluate("return el('warning').checkVisibility() && !el('learningSummary').textContent && el('learningEmpty').checkVisibility()"))
    await tab('exam')
    assert.ok(await evaluate("return !el('warning').checkVisibility() && el('learningList').textContent.includes('期末考试')"))
    await evaluate('window.onlyExams()')
    await click('tab-homework')
    assert.ok(await evaluate("return el('empty').checkVisibility() && el('warning').checkVisibility() && el('title').textContent === ''"))
    await tab('video')
    await evaluate('window.longList()')
    assert.ok(await evaluate("return el('summary').textContent.includes('180 个知识点') && !el('summary').textContent.includes('未开放')"))
    assert.ok(await evaluate("return el('learningSummary').textContent.includes('180') && el('learningList').childElementCount < 180"))
    await click('learningMore')
    await click('learningMore')
    assert.equal(await evaluate("return el('learningList').querySelectorAll('.learning-row').length"), 180)
    await select('learningSearch', '180')
    assert.equal(await evaluate("return el('learningList').querySelectorAll('.learning-row').length"), 1)
    await select('learningSearch', '')
    await evaluate('window.loadSnapshot()')
    await click('tab-homework')
}

async function checkInbox({click, evaluate, shot, win, nativeTheme}) {
    const input = (id, value) => evaluate(`
        const field = el('${id}')
        field.value = '${value}'
        field.dispatchEvent(new Event(field.type === 'search' ? 'input' : 'change'))
    `)
    const clean = async () => assert.ok(await evaluate(`
        return el('inbox').hidden && !el('inboxList').childElementCount && !el('inboxSource').childElementCount &&
            !el('inboxCourse').childElementCount && !el('inboxManager').open && !el('inboxCourseList').childElementCount &&
            !el('inboxSearch').value && el('inboxStatus').value === 'unread' &&
            ['Title', 'Sender', 'Origin', 'Time', 'Read', 'Content'].every(key => !el('inbox' + key).textContent)
    `), '离开收件箱后清空私人内容和筛选')
    const openFirst = () => evaluate("el('inboxList').querySelector('button').click()")
    const checkBadge = async expected => assert.ok(await evaluate(`
        const badge = el('inboxBadge')
        if (!${expected}) return badge.hidden && !badge.textContent && !badge.checkVisibility()
        const box = badge.getBoundingClientRect()
        const tab = el('tab-inbox').getBoundingClientRect()
        return badge.checkVisibility() && badge.textContent === '${expected}' && box.top >= 0 &&
            box.bottom <= tab.top + tab.height / 2 && box.right <= innerWidth && box.right >= tab.right - 2
    `), '收件箱未读徽标 ' + expected)
    await checkBadge(3)
    await click('tab-inbox')
    assert.ok(await evaluate(`
        return el('inboxList').childElementCount === 3 && el('inboxSummary').textContent.includes('未读 3') &&
            el('inboxStatus').value === 'unread' && el('inboxDetail').hidden && !el('inboxContent').textContent &&
            !window.readCalls.length && el('inboxList').textContent.includes('平台状态未知') &&
            ['sync', 'open', 'single', 'handled'].every(id => !el(id).checkVisibility())
    `))
    await shot('inbox-unread')
    await click('read')
    await openFirst()
    await checkBadge(2)
    assert.ok(await evaluate(`
        return el('cancel').checkVisibility() && el('inboxList').childElementCount === 2 &&
            !el('inboxList').textContent.includes('本周答疑') && el('inboxTitle').textContent === '本周答疑时间调整' &&
            el('inboxTime').textContent.includes('13:30') && el('inboxContent').textContent.includes('周四下午三点') &&
            el('inboxRead').textContent === '本地已读 · 平台未读'
    `), '后台同步时点击即本地已读，移出未读列表但保留详情')
    await evaluate('window.signedIn()')
    assert.ok(await evaluate("return el('inboxDetail').checkVisibility() && el('inboxRead').textContent.includes('本地已读')"))
    await evaluate('window.endBackground()')
    await click('inboxBack')
    await input('inboxSearch', '周四下午')
    assert.ok(await evaluate("return el('inboxEmpty').checkVisibility() && !el('inboxContent').textContent"))
    await input('inboxStatus', 'read')
    assert.ok(await evaluate("return el('inboxSearch').value === '周四下午' && el('inboxList').childElementCount === 1 && !el('inboxContent').textContent"))
    await openFirst()
    await input('inboxStatus', '')
    assert.equal(await evaluate("return el('inboxSearch').value"), '周四下午')
    await input('inboxSearch', '')
    await openFirst()
    await shot('inbox')
    await input('inboxSearch', '周老师')
    await openFirst()
    assert.ok(await evaluate("return el('inboxType').textContent === '内容摘要' && el('inboxRead').textContent === '平台已读'"))
    assert.deepEqual(await evaluate('return window.readCalls'), ['m1', 'm1', 'm1', 'm2'])
    await input('inboxSource', '高等数学')
    assert.ok(await evaluate("return el('inboxEmpty').checkVisibility() && !el('inboxContent').textContent"))
    await click('inboxClear')
    await input('inboxStatus', 'unknown')
    await openFirst()
    await checkBadge(1)
    assert.ok(await evaluate(`
        return el('inboxRead').textContent === '本地已读 · 平台状态未知' && el('inboxOrigin').textContent === '来源未提供' &&
            el('inboxType').textContent.includes('未提供') && !el('inboxContent').textContent
    `))
    await input('inboxStatus', 'unread')
    await openFirst()
    await checkBadge(0)
    assert.deepEqual(await evaluate('return window.readCalls'), ['m1', 'm1', 'm1', 'm2', 'm3', 'm4'])
    assert.ok(await evaluate(`
        return el('inboxEmpty').checkVisibility() && el('inboxTitle').textContent === '期末考试范围' &&
            el('inboxDetail').checkVisibility() && !el('inboxList').childElementCount
    `))
    await evaluate('window.refreshInbox()')
    await checkBadge(0)
    assert.ok(await evaluate("return !el('inboxList').childElementCount && el('inboxTitle').textContent === '期末考试范围'"))
    await shot('inbox-zero')
    await input('inboxStatus', 'read')
    assert.equal(await evaluate("return el('inboxList').childElementCount"), 4)
    await openFirst()
    assert.ok(await evaluate("return el('inboxRead').textContent === '本地留存' && el('inboxContent').textContent.includes('周四下午三点')"))
    assert.equal(await evaluate('return window.readCalls.length'), 6, '打开本地留存副本不重复写入')
    await shot('inbox-saved')
    await click('tab-homework')
    await clean()
    await click('tab-inbox')
    await evaluate('window.injectNotice()')
    await openFirst()
    assert.ok(await evaluate(`
        return el('inboxContent').textContent.includes('<img') &&
            !el('inbox').querySelector('img, a, iframe, video, audio, script')
    `))
    await evaluate('window.onlyInbox()')
    assert.ok(await evaluate("return el('inboxList').childElementCount === 3 && el('inboxDetail').checkVisibility()"))
    await evaluate('window.inboxFailed()')
    assert.ok(await evaluate("return el('warning').checkVisibility() && el('inboxEmpty').checkVisibility() && !el('inboxContent').textContent"))
    await evaluate('window.loadSnapshot()')
    await input('inboxSearch', '答疑')
    await click('read')
    await click('cancel')
    await clean()
    await click('tab-inbox')
    await click('settings')
    await click('disconnect')
    await click('confirm')
    await clean()
    await checkBadge(0)
    await click('tab-inbox')
    assert.ok(await evaluate("return !el('inboxContent').textContent && !el('inboxList').childElementCount && el('login').checkVisibility()"))
    await evaluate('window.loadSnapshot()')
    await click('settings')
    await click('clear')
    assert.ok(await evaluate("return el('consequence').textContent.includes('本地已读记录及通知留存副本')"))
    await click('confirm')
    await clean()
    await evaluate('window.loadSnapshot()')
    await click('tab-inbox')
    await evaluate('window.courseInbox()')
    await checkBadge(4)
    await input('inboxCourse', 'safety')
    assert.ok(await evaluate(`
        const choice = el('inboxCourse').selectedOptions[0]
        const origin = el('inboxSource').selectedOptions[0]
        const card = el('inboxList').firstElementChild
        window.learningPreview()
        window.endBackground()
        return choice.isConnected && origin.isConnected && card.isConnected && el('inboxCourse').value === 'safety'
    `), '知识点后台刷新不打断课程筛选或列表焦点')
    assert.ok(await evaluate(`
        return el('inboxList').childElementCount === 1 && el('inboxList').textContent.includes('大学生国家安全教育') &&
            el('inboxToggleCourse').checkVisibility()
    `))
    await input('inboxSource', '大学物理')
    assert.ok(await evaluate("return el('inboxEmpty').checkVisibility() && el('inboxCourse').value === 'safety'"))
    await input('inboxSource', '')
    await shot('inbox-course')
    await evaluate('window.deferNext = true')
    await click('inboxToggleCourse')
    await checkBadge(3)
    assert.ok(await evaluate("return !el('inboxList').childElementCount && el('inboxToggleCourse').disabled && !document.querySelector('dialog[open]')"))
    await evaluate('window.settle(false)')
    await checkBadge(4)
    await click('inboxToggleCourse')
    await checkBadge(3)
    assert.ok(await evaluate("return el('inboxToggleCourse').textContent === '恢复接收' && el('inboxEmpty').textContent.includes('本机拒收')"))
    await shot('inbox-muted')
    await click('inboxToggleCourse')
    await checkBadge(4)
    await click('inboxToggleCourse')
    await click('inboxManage')
    await shot('inbox-manager')
    assert.ok(await evaluate(`
        const button = el('inboxCourseList').querySelector('[data-course="safety"]')
        button.focus()
        window.learningPreview()
        window.endBackground()
        return el('inboxManager').open && document.activeElement === button
    `), '知识点后台刷新保留拒收管理界面的选择与焦点')
    await click('inboxMutedOnly')
    assert.ok(await evaluate("return el('inboxCourseList').childElementCount === 1 && el('inboxCourseList').textContent.includes('大学生国家安全教育')"))
    await evaluate("el('inboxCourseList').querySelector('button').click()")
    await checkBadge(4)
    await click('inboxManagerClose')
    await evaluate('window.onlySafety(); window.deferNext = true')
    await openFirst()
    await checkBadge(0)
    assert.ok(await evaluate("return el('inboxTitle').textContent.includes('第三单元') && el('inboxRead').textContent.includes('保存')"))
    await evaluate('window.settle(false)')
    await checkBadge(1)
    await click('inboxMuteMessage')
    await checkBadge(0)
    assert.ok(await evaluate("return !el('inboxContent').textContent && !el('inboxList').childElementCount"))
    await click('inboxToggleCourse')
    await checkBadge(1)
    await evaluate('window.deferNext = true')
    await openFirst()
    await checkBadge(0)
    await evaluate('window.settle(true)')
    await checkBadge(0)
    await evaluate('window.justCourses()')
    await click('inboxManage')
    await input('inboxManagerSearch', '古代')
    assert.equal(await evaluate("return el('inboxCourseList').querySelector('button').dataset.course"), 'literature')
    await evaluate("el('inboxCourseList').querySelector('button').click()")
    assert.equal(await evaluate("return el('inboxCourseList').querySelector('button').textContent"), '恢复接收')
    await click('inboxManagerClose')
    await evaluate('window.onlySafety()')
    nativeTheme.themeSource = 'dark'
    win.setContentSize(320, 380)
    await input('inboxCourse', 'safety')
    await shot('inbox-course-narrow')
    await click('inboxToggleCourse')
    await checkBadge(0)
    await click('inboxManage')
    await shot('inbox-manager-narrow')
    assert.ok(await evaluate(`
        const dialog = el('inboxManager')
        return dialog.scrollWidth <= dialog.clientWidth && dialog.getBoundingClientRect().bottom <= innerHeight &&
            el('inboxCourseList').clientHeight > 0
    `))
    await click('inboxManagerClose')
    await click('inboxToggleCourse')
    await checkBadge(1)
    await click('tab-homework')
    await clean()
    await evaluate('window.loadSnapshot()')
    await click('tab-inbox')
    await shot('inbox-narrow')
    await checkBadge(3)
    await evaluate('window.fullInbox()')
    await checkBadge(250)
    assert.ok(await evaluate(`
        const badge = el('inboxBadge')
        const box = badge.getBoundingClientRect()
        return box.left >= el('tab-inbox').getBoundingClientRect().left && badge.scrollWidth <= badge.clientWidth &&
            el('inboxList').childElementCount === 250
    `), '窄屏的三位数角标完整显示在收件箱页签内')
    await shot('inbox-250')
    await openFirst()
    await checkBadge(249)
    await click('inboxBack')
    await input('inboxCourse', 'safety')
    await click('inboxToggleCourse')
    await checkBadge(0)
    await click('inboxToggleCourse')
    await checkBadge(249)
    await input('inboxCourse', '')
    await evaluate('window.loadSnapshot()')
    await checkBadge(3)
    await openFirst()
    await checkBadge(2)
    assert.ok(await evaluate("return el('inboxBack').checkVisibility() && el('inboxTitle').textContent.includes('本周答疑')"))
    await click('inboxBack')
    win.setContentSize(390, 720)
    await input('inboxStatus', '')
    await shot('inbox-dark')
    await evaluate("el('inboxList').querySelectorAll('button')[1].click()")
    assert.ok(await evaluate("return el('inboxBack').checkVisibility() && el('inboxType').textContent === '内容摘要'"))
    await shot('inbox-detail-dark')
    await click('inboxBack')
    assert.ok(await evaluate("return !el('inboxContent').textContent && el('inboxList').checkVisibility()"))
    await click('tab-homework')
    await clean()
    nativeTheme.themeSource = 'light'
    win.setContentSize(1180, 680)
}

async function checkNavigation({evaluate, win}) {
    win.setContentSize(1180, 680)
    const wide = await evaluate(`
        const results = {}
        const tab = name => el('tab-' + name).click()
        const key = (element, key) => element.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}))
        window.loadSnapshot()
        const focus = el('list').querySelectorAll('button')[2]
        focus.focus()
        window.loadSnapshot()
        results.homeworkFocus = document.activeElement.textContent === focus.textContent
        el('single').click()
        el('list').querySelectorAll('button')[1].click()
        tab('exam')
        tab('homework')
        results.oldReceiptHidden = !el('feedback').checkVisibility()
        el('list').querySelector('button').click()
        window.deferNext = true
        el('single').click()
        el('list').querySelectorAll('button')[1].click()
        window.settle(true)
        results.oldReceiptHidden &&= !el('feedback').checkVisibility()
        el('sync').click()
        window.signedIn()
        results.confirmBlocked = el('question').open && el('confirm').disabled
        window.endBackground()
        results.confirmRecovered = !el('confirm').disabled
        el('dismiss').click()
        el('settings').click()
        window.signedIn()
        results.settingsBlocked = ['save','clear','disconnect'].every(id => el(id).disabled)
        window.endBackground()
        el('close').click()
        el('tab-homework').focus()
        key(el('tab-homework'), 'ArrowRight')
        results.tabKeyboard = document.activeElement === el('tab-exam') && el('tab-exam').ariaPressed === 'true'
        for (const [action, expected] of [['End','inbox'], ['Home','homework'], ['ArrowLeft','inbox']]) {
            key(document.activeElement, action)
            results.tabKeyboard &&= document.activeElement === el('tab-' + expected) && document.activeElement.ariaPressed === 'true'
        }
        tab('video')
        window.longList()
        el('learningMore').click()
        el('learningMore').click()
        el('learningScroll').scrollTop = 4000
        const position = el('learningScroll').scrollTop
        tab('exam')
        tab('homework')
        tab('video')
        results.loadedRows = el('learningList').querySelectorAll('.learning-row').length
        results.scrollRestored = position > 0 && el('learningScroll').scrollTop === position
        el('learningSearch').value = '180'
        el('learningSearch').dispatchEvent(new Event('input'))
        results.searchResetsPage = el('learningScroll').scrollTop === 0 && el('learningMore').hidden
        el('learningSearch').value = ''
        el('learningSearch').dispatchEvent(new Event('input'))
        tab('inbox')
        window.loadSnapshot()
        el('inboxManage').click()
        const row = el('inboxCourseList').querySelector('button')
        row.focus()
        row.click()
        results.managerFocus = !!document.activeElement.dataset.course && document.activeElement.dataset.course === row.dataset.course
        el('inboxManagerClose').click()
        window.fullInbox()
        const target = el('inboxList').children[120]
        const next = el('inboxList').children[121].querySelector('strong').textContent
        target.focus()
        target.click()
        el('inboxBack').click()
        results.returnToNextNotice = document.activeElement.querySelector('strong')?.textContent === next
        tab('homework')
        window.loadSnapshot()
        return results
    `)
    win.setContentSize(390, 720)
    const narrow = await evaluate(`
        const escape = () => document.activeElement.dispatchEvent(
            new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}))
        el('list').querySelector('button').click()
        escape()
        const homeworkBack = el('overview').checkVisibility() && el('list').contains(document.activeElement)
        el('tab-inbox').click()
        el('inboxList').querySelector('button').click()
        escape()
        const inboxBack = el('inboxOverview').checkVisibility() && el('inboxList').contains(document.activeElement)
        return {homeworkBack, inboxBack}
    `)
    assert.deepEqual({...wide, ...narrow}, {
        homeworkFocus:true, oldReceiptHidden:true, confirmBlocked:true, confirmRecovered:true, settingsBlocked:true,
        tabKeyboard:true, loadedRows:180, scrollRestored:true, searchResetsPage:true, managerFocus:true,
        returnToNextNotice:true, homeworkBack:true, inboxBack:true
    })
    console.log('学习通键盘、返回位置、操作回执和弹窗互斥通过')
}

async function run({app, BrowserWindow, nativeTheme, session}) {
    const dir = process.argv[2]
    if (process.env.FDUNAV_UI_SOFTWARE === '1') app.disableHardwareAcceleration()
    app.setPath('userData', dir)
    app.setPath('sessionData', dir)
    app.commandLine.appendSwitch('force-device-scale-factor', '1')
    await app.whenReady()
    session.defaultSession.webRequest.onBeforeRequest({urls: ['http://*/*', 'https://*/*']}, (_, cb) => cb({cancel: true}))
    nativeTheme.themeSource = 'light'
    const win = new BrowserWindow({
        show: false, frame: false, width: 1180, height: 680,
        webPreferences: {offscreen: true, sandbox: true, backgroundThrottling: false}
    })
    const evaluate = body => win.webContents.executeJavaScript('(() => { const el = id => document.getElementById(id); ' + body + '})()')
    const click = async id => {
        assert.ok(await evaluate("const e=el('" + id + "'); return e.checkVisibility() && !e.disabled"), id)
        await evaluate("el('" + id + "').click()")
    }
    const shot = async name => {
        await new Promise(resolve => setTimeout(resolve, 200))
        assert.ok(await evaluate('return document.documentElement.scrollWidth <= innerWidth'))
        assert.ok(await evaluate(`
            return [...document.querySelectorAll('#toolbar button')].filter(b => b.checkVisibility()).every(b => {
                const icon = b.querySelector('svg')
                const box = b.getBoundingClientRect()
                if (box.height > 44 || box.height < 32 || box.right > innerWidth || box.bottom > innerHeight) return false
                if (!icon?.checkVisibility()) return true
                const {width, height} = icon.getBoundingClientRect()
                return width <= 20 && height <= 20 && width >= 16 && height >= 16 &&
                    getComputedStyle(icon).stroke === getComputedStyle(b).color &&
                    getComputedStyle(icon).stroke !== getComputedStyle(b).backgroundColor
            })
        `), 'button geometry and icon contrast: ' + name)
        assert.ok(await evaluate(`
            if (el('welcome').hidden) return true
            const status = el('message').getBoundingClientRect()
            const controls = el('session').getBoundingClientRect()
            return controls.top >= status.bottom && controls.top - status.bottom < 40
        `), 'inline status: ' + name)
        const image = await win.webContents.capturePage().catch(async error => {
            if (error.message !== 'UnknownVizError') throw error
            win.webContents.invalidate()
            await new Promise(resolve => setTimeout(resolve, 200))
            return win.webContents.capturePage()
        })
        assert.ok(!image.isEmpty())
        if (process.env.FDUNAV_SKIP_SCREENSHOTS === '1') return
        mkdirSync(join(root, 'screenshots'), {recursive: true})
        writeFileSync(join(root, 'screenshots', name + '.png'), image.toPNG())
    }
    await win.loadFile(join(dir, 'dist', 'index.html'))
    await shot('login')
    assert.ok(await evaluate("return el('login').textContent.trim() === '登录并同步' && el('read').hidden"))
    nativeTheme.themeSource = 'dark'
    win.setContentSize(390, 640)
    await shot('login-dark')
    nativeTheme.themeSource = 'light'
    win.setContentSize(1180, 680)
    await click('login')
    assert.ok(await evaluate("return !el('cancel').hidden && el('read').hidden && el('login').hidden"))
    await shot('waiting')
    await click('cancel')
    await click('login')
    await evaluate('window.signedIn()')
    assert.ok(await evaluate("return el('message').textContent.includes('2 / 4') && !el('cancel').hidden && el('read').hidden"))
    await shot('syncing')
    await evaluate('window.fail()')
    assert.ok(await evaluate("return el('read').textContent.trim() === '重试同步' && el('login').textContent.trim() === '重新登录'"))
    await shot('failed')
    await click('read')
    await click('cancel')
    await click('read')
    await evaluate('window.fail()')
    nativeTheme.themeSource = 'dark'
    win.setContentSize(390, 640)
    await shot('failed-dark')
    await click('login')
    await shot('waiting-dark')
    await evaluate('window.fail()')
    assert.ok(await evaluate("return !el('login').hidden && el('read').hidden && el('cancel').hidden"))
    win.setContentSize(320, 380)
    await shot('timeout')
    await click('login')
    await evaluate('window.signedIn()')
    nativeTheme.themeSource = 'light'
    win.setContentSize(1180, 680)
    await evaluate('window.loadPartial()')
    const checkWarning = async id => assert.ok(await evaluate(`
        return el('${id}').textContent.includes('1 门课数据不完整') &&
            ['${id}', 'login', 'read', 'open', 'handled', 'sync', 'title'].every(id => {
                const node = el(id)
                const box = node.getBoundingClientRect()
                return node.checkVisibility() && box.top >= 0 && box.bottom <= innerHeight &&
                    box.left >= 0 && box.right <= innerWidth
            }) && !el('login').disabled && !el('read').disabled && !el('open').disabled && !el('handled').disabled
    `), '部分课程失败时，保留作业详情、错误和刷新入口')
    await checkWarning('warning')
    assert.ok(await evaluate(`
        return el('list').querySelectorAll('button').length === 2 && el('title').textContent.includes('第十二周') &&
            el('status').textContent === '未交' && el('deadline').textContent === '未核验' &&
            !el('single').checkVisibility() && el('sync').disabled
    `), '未核验日期的未交作业不可单独或批量同步')
    await click('handled')
    await evaluate("el('list').querySelector('button').click()")
    assert.ok(await evaluate("return el('title').textContent.includes('表单') && el('warning').checkVisibility()"))
    await click('open')
    assert.ok(await evaluate("return el('message').textContent === 'open:7' && el('warning').checkVisibility()"))
    await evaluate("el('search').value='无匹配'; el('search').dispatchEvent(new Event('input'))")
    assert.ok(await evaluate("return el('empty').checkVisibility() && el('warning').checkVisibility()"))
    await evaluate("el('search').value='第十二周'; el('search').dispatchEvent(new Event('input'))")
    await checkWarning('warning')
    assert.ok(await evaluate("return !el('message').checkVisibility()"), '切换作业后不展示上一项的回执')
    await click('handled')
    await evaluate("el('search').value=''; el('search').dispatchEvent(new Event('input'))")
    win.setContentSize(320, 380)
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.ok(await evaluate(`
        return innerWidth === 320 && document.documentElement.scrollWidth <= innerWidth &&
            ['warning', 'login', 'read', 'sync'].every(id => {
                const box = el(id).getBoundingClientRect()
                return el(id).checkVisibility() && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
            })
    `), '窄屏下仍可见部分同步警告和操作按钮')
    win.setContentSize(1180, 680)
    await click('read')
    assert.ok(await evaluate("return el('cancel').checkVisibility() && el('warning').checkVisibility() && el('title').textContent.includes('第十二周')"))
    await evaluate('window.loadSnapshot()')
    assert.ok(await evaluate(`
        return !el('warning').checkVisibility() && !el('feedback').checkVisibility() && !el('login').checkVisibility() &&
            el('single').checkVisibility() && !el('single').disabled && !el('sync').disabled
    `), '重试后清除警告并恢复待办操作')
    await click('read')
    await evaluate('window.keepSnapshot()')
    await checkWarning('message')
    assert.ok(await evaluate("return el('feedback').classList.contains('error') && el('message').textContent.includes('保留上次完整结果') && el('deadline').textContent.includes('23:59')"))
    await click('login')
    assert.ok(await evaluate("return el('cancel').checkVisibility() && el('title').textContent.includes('第十二周')"))
    await evaluate('window.signedIn(); window.loadSnapshot()')
    await click('read')
    await evaluate('window.expire()')
    assert.ok(await evaluate(`
        return el('login').textContent.trim() === '重新登录' && !el('read').checkVisibility() &&
            el('message').checkVisibility() && el('title').textContent.includes('第十二周') && el('open').hidden
    `), '历史数据仍可浏览，会话过期可直接重新登录')
    await click('login')
    assert.ok(await evaluate("return el('cancel').checkVisibility() && !el('options').open"))
    await evaluate('window.signedIn(); window.loadSnapshot()')
    assert.equal(await evaluate("return el('read').textContent.trim()"), '刷新')
    assert.equal(await evaluate("return el('list').querySelectorAll('button').length"), 6)
    assert.ok(await evaluate("return el('deadline').textContent.includes('23:59') && !el('list').querySelector('img')"))
    await shot('assignments')
    await checkLearning({click, evaluate, shot, win, nativeTheme})
    await checkInbox({click, evaluate, shot, win, nativeTheme})
    await evaluate("el('read').dispatchEvent(new MouseEvent('click', {shiftKey: true}))")
    assert.ok(await evaluate("return window.fullRead === true && el('read').title.includes('Shift')"))
    await click('cancel')
    await click('read')
    assert.equal(await evaluate('return window.fullRead'), false)
    assert.ok(await evaluate("return !el('list').hidden && el('list').childElementCount > 0 && !el('cancel').hidden"))
    await click('cancel')
    await evaluate('window.loadSnapshot()')
    await click('settings')
    assert.ok(await evaluate("return el('statsSummary').checkVisibility() && el('statsSummary').textContent.includes('补全 3 项状态')"))
    await shot('settings')
    await evaluate("el('urgentDays').value='0'")
    await click('save')
    assert.ok(await evaluate("return el('list').querySelector('.urgent').textContent.endsWith('1')"))
    await click('handled')
    assert.ok(await evaluate("return el('single').hidden && el('handled').getAttribute('aria-pressed')==='true'"))
    await click('handled')
    await click('single')
    assert.equal(await evaluate("return el('receipt').querySelector('#message').textContent"), 'single:1')
    await click('sync')
    await click('confirm')
    assert.equal(await evaluate("return el('message').textContent"), 'batch')
    await click('open')
    assert.equal(await evaluate("return el('message').textContent"), 'open:1')
    await evaluate("el('course').value='大学物理:1'; el('course').dispatchEvent(new Event('change'))")
    assert.equal(await evaluate("return el('list').querySelectorAll('button').length"), 1)
    await evaluate("el('search').value='习题'; el('search').dispatchEvent(new Event('input'))")
    assert.ok(await evaluate("return !el('empty').hidden && el('detail').hidden && !el('title').textContent"))
    await click('showAll')
    assert.equal(await evaluate("return el('list').querySelectorAll('button').length"), 7)
    await evaluate('window.injectTitle()')
    await evaluate("el('course').value=''; el('search').value='代码'; el('search').dispatchEvent(new Event('input'))")
    assert.ok(await evaluate("return el('title').textContent.includes('<img') && !document.querySelector('img')"))
    await evaluate("el('search').value=''")
    await evaluate("el('section').value='overdue'; el('section').dispatchEvent(new Event('change'))")
    assert.ok(await evaluate("return el('remaining').textContent === '已逾期' && el('single').hidden"))
    await evaluate("el('section').value='all'; el('search').value='习题'; el('search').dispatchEvent(new Event('input'))")
    assert.equal(await evaluate("return el('list').querySelectorAll('button').length"), 2)
    await evaluate("el('message').textContent = ''; el('list').querySelector('button').click()")
    nativeTheme.themeSource = 'dark'
    win.setContentSize(390, 720)
    await shot('narrow')
    await click('back')
    win.setContentSize(320, 380)
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.ok(await evaluate("return el('list').clientHeight > 0 && document.documentElement.scrollWidth <= innerWidth"))
    await click('settings')
    await click('disconnect')
    await click('confirm')
    assert.ok(await evaluate("return !el('login').hidden && !el('list').hidden && el('open').hidden"))
    await click('settings')
    await click('clear')
    await click('confirm')
    assert.ok(await evaluate(`
        return !el('welcome').hidden && !el('list').childElementCount && !el('title').textContent &&
            !el('learningList').childElementCount && !el('learningCourse').childElementCount && el('views').hidden
    `))
    await checkNavigation({evaluate, win})
    console.log('学习通界面交互通过，Electron ' + process.versions.electron)
}

if (process.versions.electron) {
    const electron = require('electron')
    run(electron).then(() => electron.app.exit(0), error => {
        console.error(error)
        electron.app.exit(1)
    })
} else {
    buildAndRun().catch(error => {
        console.error(error)
        process.exitCode = 1
    })
}
