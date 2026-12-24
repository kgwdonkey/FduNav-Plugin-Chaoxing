import {test} from 'node:test'
import assert from 'node:assert/strict'
import {catalogUrl, currentTermUrl, detailUrl, mergeDates, parseCatalog, parseCourse, parseModernPage, readUrl} from '../src/parser.ts'
import {catalog, course, courseUrl, detail, empty, finalCourseUrl, legacy, legacyUrl, modern, modernUrl} from './fixtures.mjs'

const subject = {courseId: '101', classId: '201', courseName: '复变函数', url: courseUrl}
const readList = html => parseModernPage(html, subject, modernUrl).items

test('课程参数分别生成两版作业地址，按作业标识匹配乱序日期和得分', () => {
    assert.deepEqual(parseCatalog(catalog), {semester: '2026-1', courses: [subject]})
    assert.deepEqual(parseCourse(course, subject, finalCourseUrl), {modernUrl, legacyUrl})
    const list = readList(modern)
    const [pending, graded] = mergeDates(list, legacy)
    assert.deepEqual(pending, {
        ...subject, id: '301', title: '第六章 · 留数', status: 'pending', statusText: '未交',
        assignedAt: '2026-12-22T01:10:00.000Z', deadline: '2027-01-03T15:59:00.000Z', score: null, url: detail
    })
    assert.equal(graded.id, '302')
    assert.equal(graded.status, 'completed')
    assert.equal(graded.score, '92')
    assert.equal(graded.deadline, '2026-12-16T12:30:00.000Z')
    assert.equal(graded.url, 'https://mooc1.chaoxing.com/mooc2/work/task?workId=302')
    assert.equal(list[0].deadline, null)
})

test('另一版学期和课程导航可用，按课程和班级组合去重', () => {
    const item = '<li class="zmy_item"><a class="zmy_pic" href="/courselist/opencoursenewfy?courseId=101&amp;clazzId=201"></a>' +
        '<dl class="zmy_info"><dt>复变函数 (一班)</dt></dl></li>'
    const html = '<div id="selectdd"><p class="zse_p">春季</p><a semesternum="0">全部课程</a>' +
        '<a semesternum="2027-2">春季</a></div><ul>' + item + item + item.replace('201', '202') + '</ul>'
    const {semester, courses} = parseCatalog(html)
    assert.equal(semester, '2027-2')
    assert.deepEqual(courses.map(c => [c.courseName, c.classId]), [['复变函数', '201'], ['复变函数', '202']])
    assert.equal(courses[0].url, courseUrl.split('&cpi')[0])
    assert.throws(() => parseCatalog(html.replaceAll('春季', '')))
})

test('全部课程页使用已列出的最新学期，排序与年份不影响选择', () => {
    const page = catalog.replace(/<select.*<\/select>/, `
        <select id="yearList">
            <option selected value="0">全部课程</option>
            <option value="20312">2031-2032第二学期</option>
            <option value="20322">2032-2033第二学期</option>
            <option value="20321">2032-2033第一学期</option>
        </select>`)
    const target = new URL(currentTermUrl(page))
    assert.equal(target.origin + target.pathname, catalogUrl.split('?')[0])
    assert.deepEqual(Object.fromEntries(target.searchParams), {
        ctype: '0', semesternum: '20322', showContent: '2032-2033第二学期'
    })
    assert.throws(() => parseCatalog(page), /无法确认学期/)
    const chosen = code => page.replace('selected ', '').replace('value="' + code, 'selected value="' + code)
    assert.equal(currentTermUrl(chosen('20312')), target.href)
    assert.equal(currentTermUrl(chosen('20322')), null)
    assert.equal(parseCatalog(chosen('20322')).semester, '2032-2033第二学期')
})

test('可见学期选择优先于隐藏的零值，支持仅有新导航的页面且不循环跳转', () => {
    const courses = catalog.slice(catalog.indexOf('<div'))
    const picker = `<div id="selectdd">
        <p class="zse_p">全部课程</p><a semesternum="0">全部课程</a>
        <a semesternum="20261">2026-2027第一学期</a>
        <a semesternum="20252">2025-2026第二学期</a>
    </div>`
    const mixed = '<select id="yearList"><option selected value="0">全部课程</option></select>' + picker
    const visible = '<p class="zse_p">2026-2027第一学期</p>' + catalog.replace('2026-1', '0')
    assert.equal(parseCatalog(visible).semester, '2026-2027第一学期')
    assert.equal(currentTermUrl(visible), null)
    for (const page of [picker + courses, mixed + courses]) {
        const expected = catalogUrl.split('?')[0] + '?ctype=0&semesternum=20261&showContent=' + encodeURIComponent('2026-2027第一学期')
        assert.equal(currentTermUrl(page), expected)
        assert.throws(() => parseCatalog(page), /无法确认学期/)
        const selected = page.replace('全部课程</p>', ' 2026-2027 第一学期 </p>')
        assert.equal(currentTermUrl(selected), null)
        assert.equal(parseCatalog(selected).semester, '2026-2027第一学期')
    }
})

test('仅生成正式学期选项的只读查询，不从任意网页文本或链接拼接跳转', () => {
    assert.equal(currentTermUrl(catalog), null)
    assert.equal(currentTermUrl('<form>请登录</form>'), null)
    const page = `<div id="selectdd"><p class="zse_p">全部课程</p>
        <a semesternum="0">全部课程</a>
        <a semesternum="20263">2026-2027第三学期</a>
        <a semesternum="20261&amp;x=1">2026-2027第一学期</a>
        <a semesternum="20301">2030-2031第一学期&amp;other=1</a>
        <a semesternum="20271">全部课程</a></div>`
    assert.equal(currentTermUrl(page), null)
    const option = '<a semesternum="20261" href="https://example.invalid/">2026-2027第一学期</a>'
    assert.equal(currentTermUrl(page.replace('</div>', option + '</div>')),
        currentTermUrl('<select id="yearList"><option value="20261"></option></select>'))
    assert.equal(currentTermUrl('<a semesternum="20261"></a>'), null)
})

test('以课程页当前展示文案校准旧导航，识别分散在页面中的学期链接', () => {
    const all = '<div>当前展示的是<span>全部课程</span>，可切换学期筛选课程</div>'
    const term = '<div>当前展示的是 <b>2026-2027第一学期</b> 的课程，可切换学期筛选课程或查看全部课程</div>'
    const links = '<nav><a semesternum="20252">2025-2026第二学期</a></nav>' +
        '<aside><a href="https://example.invalid/" semesternum="20261">2026-2027第一学期</a></aside>'
    const courses = catalog.slice(catalog.indexOf('<div')).replace('courseId=101', 'role=0&amp;courseId=101')
    const first = all + links + courses + '<script>' + term + '</script>'
    assert.equal(new URL(currentTermUrl(first)).searchParams.get('semesternum'), '20261')
    assert.throws(() => parseCatalog(first), /无法确认学期/)
    const selected = term + links + courses + '<style>/*当前展示的是全部课程*/</style>' +
        '<script>const info = "当前展示的是全部课程"</script><p class="zse_p">全部课程</p>'
    assert.equal(currentTermUrl(selected), null)
    assert.equal(parseCatalog(selected).semester, '2026-2027第一学期')
    assert.equal(parseCatalog(selected).courses[0].courseId, '101')
    assert.equal(currentTermUrl(selected.replace('2026-2027第一学期', '2025-2026第二学期')), currentTermUrl(first))
    assert.equal(currentTermUrl(selected.replace('2026-2027第一学期', '2027-2028第一学期')), null)
    assert.equal(parseCatalog(term + catalog.replace('2026-1', '0')).semester, '2026-2027第一学期')
    assert.throws(() => parseCatalog(all + catalog.replace('2026-1', '20261')), /无法确认学期/)
})

test('非连续学年、空编号或仅脚本含展示文案时不确认当前学期', () => {
    const courses = catalog.slice(catalog.indexOf('<div'))
    const malformed = '<p>当前展示的是2026-2028第一学期的课程，可切换学期筛选课程</p>' +
        '<a semesternum="20261">2026-2028第一学期</a><a semesternum="">2026-2027第一学期</a>'
    const scripted = '<script>const label = "当前展示的是2026-2027第一学期的课程"</script>'
    for (const html of [malformed, scripted]) {
        assert.equal(currentTermUrl(html + courses), null)
        assert.throws(() => parseCatalog(html + courses), /无法确认学期/)
    }
})

test('未登录、学期未知、课程不完整均不能作为无作业结果', () => {
    for (const page of ['<form>登录超星</form>', catalog.replace('2026-1', '0'), catalog.replace('myde_course_item', ''),
        catalog.replace('clazzId', 'other'), catalog.replace('href=', 'hidden='), catalog.replace('复变函数', '')]) {
        assert.throws(() => parseCatalog(page))
    }
    for (const page of [empty.replace('101', '102'), empty.replace('value="0"', 'value="1"'),
        empty.replace('id="status"', ''), empty.replace('暂无作业', '登录'), '<div class="bottomList"></div>']) {
        assert.throws(() => readList(page))
    }
    assert.deepEqual(readList(empty), [])
})

test('只读入口允许相对跳转，拒绝未获准路径、凭据、端口和详情页', () => {
    assert.equal(readUrl('/courselist/study?v=1', courseUrl), catalogUrl)
    for (const url of [catalogUrl, courseUrl, finalCourseUrl, modernUrl, legacyUrl,
        'https://mooc1.chaoxing.com/mooc-ans/work/getAllWork', 'https://mooc1.chaoxing.com/mycourse/transfer',
        'https://mooc1.chaoxing.com/mooc-ans/mycourse/studentcourse']) {
        assert.equal(readUrl(url), url)
        assert.equal(detailUrl(url), null)
    }
    for (const url of [detail, 'http://mooc1.chaoxing.com/work/getAllWork', '//mooc1.chaoxing.com.invalid/work/getAllWork',
        'https://person@mooc1.chaoxing.com/work/getAllWork', 'https://mooc1.chaoxing.com:444/work/getAllWork',
        'https://mooc1.chaoxing.com/work/getAllWork/submit', 'https://mooc1.chaoxing.com/mooc-ans/work/addStudentWorkNewWeb',
        'javascript:void(0)', 'https://[invalid/?enc=secret']) {
        assert.throws(() => readUrl(url, catalogUrl), {message: '超星页面地址超出允许的只读范围'})
    }
    assert.throws(() => parseCatalog(catalog.replace('/courselist/opencoursenewfy', '/courselist/study')))
    assert.throws(() => parseCourse(course.replace('mooc2/work/list', 'work/getAllWork'), subject, finalCourseUrl))
})

test('课程与班级都要匹配，缺旧版参数可保留新版，查询参数独立编码', () => {
    for (const html of [course.replace('101', '111'), course.replace('201', '211'), course.replace('workEnc', 'other'),
        course.replace('dataname="zy"', ''), course.replace('mooc1.chaoxing.com', 'invalid.test')]) {
        assert.throws(() => parseCourse(html, subject, finalCourseUrl))
    }
    const result = parseCourse(course.replace('oldenc', 'other').replace('value="student"', 'value="a+b&amp;c"'),
        subject, finalCourseUrl)
    assert.equal(result.legacyUrl, null)
    assert.equal(new URL(result.modernUrl).searchParams.get('stuenc'), 'a+b&c')
})

test('只允许用户打开有唯一作业标识的详情页，异常地址不进入作业数据', () => {
    assert.equal(detailUrl(detail), detail)
    for (const url of [detail.replace('https:', 'http:'), detail.replace('task', 'submit'), detail.replace('mooc1', 'demo@mooc1'),
        detail.replace('chaoxing.com', 'chaoxing.com.invalid'), detail.replace('.com', '.com:9000')]) {
        assert.equal(detailUrl(url), null)
        assert.equal(readList(modern.replace(detail, url))[0].url, null)
    }
    for (const url of ['javascript:void(0)', detail.split('?')[0], detail + '&workId=305', detail + '%3Aother']) {
        assert.equal(detailUrl(url), null)
        assert.throws(() => readList(modern.replace(detail, url)))
    }
})

test('保留平台原始状态，未知状态不推测为未交，重复项去重且不吞掉冲突', () => {
    const [first, second] = readList(modern.replace('未交', '待批阅').replace('已完成', '已退回'))
    assert.equal(first.status, 'submitted')
    assert.equal(second.statusText, '已退回')
    assert.equal(second.status, 'unknown')
    assert.equal(readList(modern + modern).length, 2)
    assert.throws(() => readList(modern.replace('302', '301')))
    assert.throws(() => readList(modern.replace('data=', 'href=')))
    assert.throws(() => readList(modern.replace('未交', '')))
    assert.throws(() => readList('<input id="classId" value="204">' + modern))
})

test('旧版额外历史作业不混入结果，重复、缺失和无法识别的日期列表报错', () => {
    const list = readList(modern)
    assert.equal(mergeDates(list.slice(1), legacy.replace('2027-01-03 23:59', '历史时间未知')).length, 1)
    for (const page of [legacy.replace('301', '302'), legacy.replace('301', '303'), legacy.replace('data="301"', ''),
        '<form>请重新登录</form>']) assert.throws(() => mergeDates(list, page))
})

test('始终按北京时间解析，正确区分闰日、非法日期和未设置截止时间', () => {
    const deadline = value => mergeDates(readList(modern), legacy.replace('2027-01-03 23:59', value))[0].deadline
    assert.equal(deadline('2028-02-29 03:21:07'), '2028-02-28T19:21:07.000Z')
    assert.equal(deadline('不限'), null)
    assert.equal(deadline(''), null)
    for (const time of ['2027-02-29 05:06', '2027-01-02 24:00', '2027-12-01 10:66', '剩余 3 天']) {
        assert.throws(() => deadline(time))
    }
})
