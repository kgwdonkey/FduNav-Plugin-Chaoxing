export const courseUrl = 'https://fycourse.fanya.chaoxing.com/courselist/opencoursenewfy?courseId=101&clazzId=201&cpi=example'
export const finalCourseUrl = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=101&clazzid=201'
const common = 'courseId=101&classId=201&cpi=example&ut=s'
export const modernUrl = 'https://mooc1.chaoxing.com/mooc2/work/list?' + common + '&t=1&stuenc=student&enc=modern'
export const legacyUrl = 'https://mooc1.chaoxing.com/work/getAllWork?' + common + '&isdisplaytable=2&openc=open&enc=legacy'
export const detail = 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/task?workId=301'
export const examUrl = 'https://mooc1.chaoxing.com/exam-ans/mooc2/exam/exam-list?courseid=101&clazzid=201&cpi=example&ut=s&t=1&stuenc=student&enc=exam&openc=open'
export const inboxUrl = 'https://notice.chaoxing.com/mobile/notice/getNoticeList?type=2'
export const inboxResult = JSON.stringify({status: true, topNotices: [], notices: {lastPage: 1, list: [{
    idCode: 'fixture-01', title: '课程通知', courseName: '复变函数', sourceName: '复变函数', createrName: '测试教师',
    isread: 0, insertTime: '2027-01-03 08:30:00', content: '<p>请查看课程安排。</p>'
}]}})
export const chaptersUrl = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse?courseid=101&clazzid=201&cpi=example&enc=student&openc=open&fromMiddle=1&ut=s'
export const statsUrl = 'https://stat2-ans.chaoxing.com/study-data/index?courseid=101&clazzid=201&cpi=example&ut=s'
export const taskStatsUrl = 'https://stat2-ans.chaoxing.com/stat2/task/s/progress/detail?clazzid=201&courseid=101&cpi=example&ut=s&pEnc=stat&page=1&pageSize=16&status=0'
export const quizStatsUrl = 'https://stat2-ans.chaoxing.com/stat2/chapter-exam/s/tests/data?clazzid=201&courseid=101&cpi=example&ut=s&pEnc=quiz&page=1&pageSize=16&status=0'
export const cardUrl = (knowledge, num) => 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?clazzid=201&courseid=101&knowledgeid=' + knowledge + '&num=' + num + '&ut=s&cpi=example&mooc2=1'

export const catalog = `
<select id="yearList"><option selected value="2026-1">秋季学期</option></select>
<div class="myde_course_item" cname="复变函数">
  <div class="myde_course_pic"><a href="${courseUrl.replaceAll('&', '&amp;')}">课程主页</a></div>
</div>`

export const course = `
<ul><li dataname="zy"><a data-url="https://mooc1.chaoxing.com/mooc2/work/list">作业</a></li></ul>
<input id="courseid" value="101"><input id="clazzid" value="201">
<input id="cpi" value="example"><input id="t" value="1">
<input id="enc" value="student"><input id="workEnc" value="modern">
<input id="openc" value="open"><input id="oldenc" value="legacy">`

export const fullCourse = course + '<input id="examEnc" value="exam">'
export const examList = `
<div class="bottomList"><ul><li><div onclick="goTest('101',401,0,'2027-01-04 11:00:00.0')">
  <p class="overHidden2">综合测评</p><p class="status">未开始</p>
</div></li></ul></div>`
export const chapters = `
<div class="chapter_unit">
    <h2><span class="catalog_num">第一章</span><span class="catalog_name">复数与复变函数</span></h2>
    <div class="chapter_item" id="cur401"><a class="clicktitle">1.1 复平面</a><input class="knowledgeJobCount" value="2"></div>
    <div class="chapter_item" id="cur402"><a class="clicktitle">1.2 复变函数的极限</a></div>
</div>`
export const cards = attachments => '<script>var mArg = ' + JSON.stringify({attachments}) + ';</script>'
export const endCards = '<script>var mArg = $mArg;</script>'
export const studyPages = new Map([
    [examUrl, examList], [chaptersUrl, chapters],
    [cardUrl(401, 0), cards([{type: 'video', jobid: '501', property: {name: '复数的几何表示'}, isPassed: true}])],
    [cardUrl(401, 1), cards([{type: 'workid', jobid: 'workid502', property: {title: '复平面单元测验'}, isSubmitted: false}])],
    [cardUrl(401, 2), endCards],
    [cardUrl(402, 0), cards([{type: 'video', jobid: '503', property: {name: '极限概念'}}])],
    [cardUrl(402, 1), endCards],
    [statsUrl, '<input id="pEnc" value="quiz"><script>var jobEnc="stat";</script>'],
    [taskStatsUrl, JSON.stringify({data: {pageInfo: {totalPage: 1}, results: [{id: 402, list: [
        {chapterId: 402, jobId: '503', type: '视频', status0: 1, status: '已完成'}
    ]}]}})],
    [quizStatsUrl, JSON.stringify({data: {pageInfo: {totalPage: 1}, results: [
        {chapterId: 401, workId: 502, statusStr: '未完成', fullScore: 40, actualScore: 0}
    ]}})]
])

export const empty = `
<div class="task-list">
  <input id="courseId" value="101"><input id="status" value="0">
  <div class="has-content"><div class="null-data">暂无作业</div></div>
</div>`

export const modern = `
<div class="bottomList"><ul>
  <li data="${detail}">
    <div class="right-content"><p class="overHidden2">第六章 · 留数</p><span class="status">未交</span></div>
  </li>
  <li data="/mooc2/work/task?workId=302">
    <div class="right-content"><p class="overHidden2">第五章 · 级数</p><span class="status">已完成</span></div>
  </li>
</ul></div>`

export const legacy = `
<div class="ulDiv"><ul>
  <li>
    <div class="titTxt">
      <a title="级数" href="/mooc2/work/task?workId=302">第五章</a>
      <span class="pt5">开始时间：2026-12-09 08:00</span>
      <span class="pt5">截止时间：2026-12-16 20:30</span>
    </div>
    <div class="titOper"><span class="fl">92</span><span class="maxScore">100</span></div>
  </li>
  <li>
    <div class="titTxt">
      <a title="留数" data="301">第六章</a>
      <span class="pt5"><b>开始时间：</b>2026-12-22 09:10</span>
      <span class="pt5"><b>截止时间：</b>2027-01-03 23:59</span>
    </div>
  </li>
</ul></div>`
