// ==UserScript==
// @name         S1 Reader Spike (S0)
// @namespace    https://github.com/leodt/s1-pwa
// @version      0.1.0
// @description  S0 真机与桌面端能力验证脚本（访问 https://stage1st.com/2b/?s1r_spike=1 启动）
// @match        https://stage1st.com/2b/*
// @match        https://stage1st.com/2b
// @run-at       document-end
// @inject-into  content
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.xmlHttpRequest
// @connect      stage1st.com
// @connect      s1-pwa.leodt2.workers.dev
// @connect      localhost
// @connect      127.0.0.1
// @noframes
// ==/UserScript==

;(function () {
  'use strict'

  const ACTIVATION_PARAM = 's1r_spike'
  const DEFAULT_WORKER_ORIGIN = 'https://s1-pwa.leodt2.workers.dev'
  const MOBILE_UA =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
  const HTML_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
  const READING_SCHEMA_VERSION = '2'
  const TEST_TID = 99999999

  function isActivated() {
    const search = new URLSearchParams(window.location.search)
    if (search.get(ACTIVATION_PARAM) === '1') return true
    return window.location.hash.includes(`${ACTIVATION_PARAM}=1`)
  }

  function isWafChallengeHtml(html) {
    return html.includes('aliyunCaptcha') && (html.includes('renderData') || html.includes('requestInfo'))
  }

  function isWafHeader(rawHeader) {
    return (rawHeader || '').toLowerCase().includes('http_security_level')
  }

  function parseHeaderFromRaw(rawHeaders, name) {
    const target = name.toLowerCase()
    for (const line of (rawHeaders || '').split(/\r?\n/)) {
      const idx = line.indexOf(':')
      if (idx === -1) continue
      if (line.slice(0, idx).trim().toLowerCase() === target) {
        return line.slice(idx + 1).trim()
      }
    }
    return ''
  }

  function parseUid(html) {
    const match = /\bdiscuz_uid\s*=\s*['"]?(\d+)/.exec(html || '')
    return match ? Number.parseInt(match[1], 10) : 0
  }

  function inspectMobileHtml(html, finalUrl) {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const bodyClass = doc.body?.className || ''
    const uid = parseUid(html)
    const waf = isWafChallengeHtml(html)
    const isIndex = bodyClass.split(/\s+/).includes('pg_index')
    const isForum = bodyClass.split(/\s+/).includes('pg_forumdisplay')
    const isThread = bodyClass.split(/\s+/).includes('pg_viewthread')
    const forumLinks = Array.from(doc.querySelectorAll('.forumlist .sub-forum ul li a[href*="fid="]'))
    const threadItems = Array.from(doc.querySelectorAll('.threadlist li.list'))
    const posts = Array.from(doc.querySelectorAll('.viewthread .plc.cl[id^="pid"]'))
    return {
      finalUrl,
      waf,
      uid,
      bodyClass,
      isMobileIndex: isIndex && forumLinks.length > 0,
      isMobileForum: isForum && threadItems.length > 0,
      isMobileThread: isThread && posts.length > 0,
      counts: {
        forums: forumLinks.length,
        threads: threadItems.length,
        posts: posts.length,
      },
      firstFid: extractNumber(forumLinks[0]?.getAttribute('href'), /[?&]fid=(\d+)/),
      firstTid: extractNumber(
        threadItems[0]?.querySelector('a[href*="tid="]')?.getAttribute('href'),
        /(?:[?&]tid=|thread-)(\d+)/,
      ),
      firstPostPid: extractNumber(posts[posts.length - 1]?.getAttribute('id'), /^pid(\d+)$/),
      sampleImages: collectSampleImages(doc, finalUrl),
    }
  }

  function extractNumber(text, regex) {
    if (!text) return null
    const match = regex.exec(text)
    return match?.[1] ? Number.parseInt(match[1], 10) : null
  }

  function collectSampleImages(doc, baseUrl) {
    const seen = new Set()
    const list = []
    for (const img of Array.from(doc.querySelectorAll('.viewthread .message img'))) {
      const raw = img.getAttribute('file') || img.getAttribute('src')
      if (!raw || raw.startsWith('data:')) continue
      try {
        const abs = new URL(raw, baseUrl).toString()
        if (seen.has(abs)) continue
        seen.add(abs)
        list.push(abs)
        if (list.length >= 4) break
      } catch {
        // ignore invalid url
      }
    }
    return list
  }

  function getGmXhr() {
    if (typeof GM !== 'undefined' && typeof GM.xmlHttpRequest === 'function') {
      return GM.xmlHttpRequest.bind(GM)
    }
    if (typeof GM_xmlhttpRequest === 'function') {
      return GM_xmlhttpRequest
    }
    return null
  }

  async function gmGet(key, fallback = '') {
    if (typeof GM !== 'undefined' && typeof GM.getValue === 'function') {
      return await GM.getValue(key, fallback)
    }
    return fallback
  }

  async function gmSet(key, value) {
    if (typeof GM !== 'undefined' && typeof GM.setValue === 'function') {
      await GM.setValue(key, value)
      return true
    }
    return false
  }

  function gmRequest(details) {
    const xhr = getGmXhr()
    if (!xhr) return Promise.reject(new Error('GM.xmlHttpRequest 不可用'))
    return new Promise((resolve, reject) => {
      xhr({
        ...details,
        onload: (res) => resolve(res),
        onerror: (err) => reject(new Error(err?.error || 'GM.xmlHttpRequest 网络错误')),
        ontimeout: () => reject(new Error('GM.xmlHttpRequest 超时')),
      })
    })
  }

  async function fetchS1ViaFetch(url) {
    const res = await fetch(url, { credentials: 'same-origin', redirect: 'follow' })
    const html = await res.text()
    const tengine = res.headers.get('x-tengine-error') || ''
    return {
      status: res.status,
      finalUrl: res.url,
      waf: isWafHeader(tengine) || isWafChallengeHtml(html),
      tengine,
      html,
    }
  }

  async function fetchS1ViaGmMobileUa(url) {
    const res = await gmRequest({
      method: 'GET',
      url,
      timeout: 15000,
      headers: {
        'User-Agent': MOBILE_UA,
        Accept: HTML_ACCEPT,
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
    })
    const html = res.responseText || ''
    const tengine = parseHeaderFromRaw(res.responseHeaders, 'x-tengine-error')
    return {
      status: res.status,
      finalUrl: res.finalUrl || url,
      waf: isWafHeader(tengine) || isWafChallengeHtml(html),
      tengine,
      html,
    }
  }

  function showWafNotice() {
    console.info('[S1 Spike] 检测到阿里云 ESA 人机验证页，已放行不接管。')
    const pill = document.createElement('div')
    pill.textContent = 'S1 Spike：检测到人机验证页，已放行（通过后将自动进入测试面板）'
    Object.assign(pill.style, {
      position: 'fixed',
      left: '12px',
      right: '12px',
      bottom: '12px',
      zIndex: '2147483647',
      padding: '10px 14px',
      borderRadius: '10px',
      background: '#3f3a35',
      color: '#fbfcf2',
      fontSize: '13px',
      textAlign: 'center',
      boxShadow: '0 4px 16px rgba(0,0,0,0.2)',
    })
    document.body?.appendChild(pill)
  }

  function exitToNativeS1() {
    const next = new URL(window.location.href)
    next.searchParams.delete(ACTIVATION_PARAM)
    if (next.hash.includes(`${ACTIVATION_PARAM}=1`)) {
      next.hash = ''
    }
    window.location.href = next.toString()
  }

  function takeoverDocument() {
    for (const node of Array.from(document.head.querySelectorAll('link[rel="stylesheet"], style'))) {
      node.remove()
    }
    let viewport = document.head.querySelector('meta[name="viewport"]')
    if (!viewport) {
      viewport = document.createElement('meta')
      viewport.setAttribute('name', 'viewport')
      document.head.appendChild(viewport)
    }
    viewport.setAttribute('content', 'width=device-width, initial-scale=1, maximum-scale=5, viewport-fit=cover')

    document.title = 'S1 Reader Spike (S0)'
    document.documentElement.removeAttribute('style')
    document.documentElement.className = ''
    document.body.removeAttribute('style')
    document.body.className = ''
    document.body.replaceChildren()

    const style = document.createElement('style')
    style.textContent = `
      :root { color-scheme: light; font-size: 16px; }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        padding: env(safe-area-inset-top) 14px calc(28px + env(safe-area-inset-bottom)) 14px;
        background: #f6f7eb;
        color: #504945;
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", sans-serif;
        line-height: 1.5;
      }
      .wrap { max-width: 820px; margin: 14px auto; display: grid; gap: 12px; }
      .card { background: #fbfcf2; border: 1px solid #cccc99; border-radius: 10px; padding: 12px 14px; }
      h1 { margin: 0 0 6px; font-size: 18px; color: #3f3a35; }
      h2 { margin: 0 0 8px; font-size: 15px; color: #3f3a35; }
      .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
      input {
        flex: 1; min-width: 180px; padding: 8px 10px; border: 1px solid #cccc99;
        border-radius: 8px; background: #fff; color: #3f3a35; font-size: 14px;
      }
      button {
        padding: 8px 12px; border: 1px solid #427b58; border-radius: 8px;
        background: #427b58; color: #fbfcf2; font-size: 14px; cursor: pointer;
      }
      button.secondary { background: #d7dec7; color: #3f3a35; border-color: #cccc99; }
      button.danger { background: #9c2c2f; border-color: #9c2c2f; }
      button:disabled { opacity: 0.55; cursor: not-allowed; }
      .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; }
      .ok { background: #d8ead9; color: #245437; }
      .warn { background: #f8e5cc; color: #8c4508; }
      .fail { background: #f5d6d7; color: #821d20; }
      .muted { color: #6b6157; font-size: 13px; }
      pre {
        margin: 8px 0 0; padding: 8px 10px; border-radius: 8px; background: #f0f2e1;
        overflow-x: auto; font-size: 12px; white-space: pre-wrap; word-break: break-all;
      }
      .imgs { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 8px; margin-top: 8px; }
      .img-box { border: 1px solid #cccc99; border-radius: 8px; padding: 6px; background: #fff; font-size: 12px; }
      .img-box img { max-width: 100%; max-height: 120px; display: block; margin-bottom: 4px; object-fit: contain; }
    `
    document.head.appendChild(style)

    const root = document.createElement('div')
    root.className = 'wrap'
    document.body.appendChild(root)
    return root
  }

  function makeCard(title) {
    const card = document.createElement('section')
    card.className = 'card'
    const h2 = document.createElement('h2')
    h2.textContent = title
    card.appendChild(h2)
    return card
  }

  function setStatus(container, level, summary, detail) {
    container.replaceChildren()
    const badge = document.createElement('span')
    badge.className = `badge ${level}`
    badge.textContent = level === 'ok' ? 'PASS' : level === 'warn' ? 'WARN' : 'FAIL'
    const span = document.createElement('span')
    span.style.marginLeft = '8px'
    span.textContent = summary
    container.appendChild(badge)
    container.appendChild(span)
    if (detail !== undefined) {
      const pre = document.createElement('pre')
      pre.textContent = typeof detail === 'string' ? detail : JSON.stringify(detail, null, 2)
      container.appendChild(pre)
    }
  }

  async function main() {
    if (!isActivated()) return

    const initialHtml = document.documentElement?.outerHTML || ''
    if (isWafChallengeHtml(initialHtml)) {
      showWafNotice()
      return
    }

    const root = takeoverDocument()
    const report = {
      timestamp: new Date().toISOString(),
      ua: navigator.userAgent,
      isMobileUa: /iPhone|iPad|Android|Mobile/i.test(navigator.userAgent),
      gmApis: {
        getValue: typeof GM !== 'undefined' && typeof GM.getValue === 'function',
        setValue: typeof GM !== 'undefined' && typeof GM.setValue === 'function',
        xmlHttpRequest: getGmXhr() !== null,
      },
      checks: {},
    }

    // Header
    const headCard = makeCard('S1 Reader 油猴 S0 验证面板')
    const headDesc = document.createElement('p')
    headDesc.className = 'muted'
    headDesc.textContent = `UA: ${navigator.userAgent}`
    const headRow = document.createElement('div')
    headRow.className = 'row'
    const runAllBtn = document.createElement('button')
    runAllBtn.textContent = '运行基础检查（1-4 + 6）'
    const copyBtn = document.createElement('button')
    copyBtn.className = 'secondary'
    copyBtn.textContent = '复制脱敏报告'
    const exitBtn = document.createElement('button')
    exitBtn.className = 'secondary'
    exitBtn.textContent = '退出回 S1 原页面'
    exitBtn.onclick = exitToNativeS1
    headRow.append(runAllBtn, copyBtn, exitBtn)
    headCard.append(headDesc, headRow)
    root.appendChild(headCard)

    // Config card for Worker & Token
    const cfgCard = makeCard('Worker 配置（用于检查 5）')
    const cfgRow = document.createElement('div')
    cfgRow.className = 'row'
    const workerInput = document.createElement('input')
    workerInput.placeholder = 'Worker Origin，例如 https://s1-pwa.leodt2.workers.dev'
    workerInput.value = await gmGet('spike_worker_origin', DEFAULT_WORKER_ORIGIN)
    const tokenInput = document.createElement('input')
    tokenInput.type = 'password'
    tokenInput.placeholder = 'ACCESS_TOKEN（同步令牌，不会写入报告）'
    tokenInput.value = await gmGet('spike_access_token', '')
    const saveCfgBtn = document.createElement('button')
    saveCfgBtn.className = 'secondary'
    saveCfgBtn.textContent = '保存到 GM 存储'
    cfgRow.append(workerInput, tokenInput, saveCfgBtn)
    const cfgOut = document.createElement('div')
    cfgOut.style.marginTop = '8px'
    cfgCard.append(cfgRow, cfgOut)
    root.appendChild(cfgCard)

    // Check containers
    const c1Card = makeCard('检查 1：同源 fetch("forum.php?mobile=2")')
    const c1Out = document.createElement('div')
    c1Card.appendChild(c1Out)

    const c2Card = makeCard('检查 2：GM.xmlHttpRequest 覆盖手机 UA + 列表/帖子抽样')
    const c2Out = document.createElement('div')
    c2Card.appendChild(c2Out)

    const c3Card = makeCard('检查 3：goto=findpost 重定向定位')
    const c3Out = document.createElement('div')
    c3Card.appendChild(c3Out)

    const c4Card = makeCard('检查 4：GM.getValue / GM.setValue 持久存储')
    const c4Out = document.createElement('div')
    c4Card.appendChild(c4Out)

    const c5Card = makeCard('检查 5：Worker 跨域历史接口（CORS + keepalive）')
    const c5Row = document.createElement('div')
    c5Row.className = 'row'
    const c5ReadBtn = document.createElement('button')
    c5ReadBtn.textContent = '只读测试（health + GET history）'
    const c5WriteBtn = document.createElement('button')
    c5WriteBtn.className = 'secondary'
    c5WriteBtn.textContent = `读写测试（PUT keepalive + DELETE tid=${TEST_TID}）`
    const c5GmBtn = document.createElement('button')
    c5GmBtn.className = 'secondary'
    c5GmBtn.textContent = '对照：GM.xmlHttpRequest 调 health'
    c5Row.append(c5ReadBtn, c5WriteBtn, c5GmBtn)
    const c5Out = document.createElement('div')
    c5Out.style.marginTop = '8px'
    c5Card.append(c5Row, c5Out)

    const c6Card = makeCard('检查 6：直接 <img src> 加载站内/外站图')
    const c6Out = document.createElement('div')
    const c6Imgs = document.createElement('div')
    c6Imgs.className = 'imgs'
    c6Card.append(c6Out, c6Imgs)

    root.append(c1Card, c2Card, c3Card, c4Card, c5Card, c6Card)

    let detectedUid = 0
    let samplePost = null // { tid, pid, transport }
    let sampleImages = []

    saveCfgBtn.onclick = async () => {
      const origin = workerInput.value.trim().replace(/\/+$/, '')
      const token = tokenInput.value.trim()
      workerInput.value = origin
      await gmSet('spike_worker_origin', origin)
      await gmSet('spike_access_token', token)
      setStatus(cfgOut, 'ok', '已保存到 GM 存储')
    }

    copyBtn.onclick = async () => {
      const text = JSON.stringify(report, null, 2)
      try {
        await navigator.clipboard.writeText(text)
        copyBtn.textContent = '已复制 ✓'
        setTimeout(() => (copyBtn.textContent = '复制脱敏报告'), 1500)
      } catch {
        window.prompt('复制以下报告内容：', text)
      }
    }

    async function runCheck1() {
      try {
        const res = await fetchS1ViaFetch('https://stage1st.com/2b/forum.php?mobile=2')
        const info = inspectMobileHtml(res.html, res.finalUrl)
        if (info.uid > 0) detectedUid = info.uid
        const summary = {
          status: res.status,
          finalUrl: res.finalUrl,
          waf: res.waf,
          uid: info.uid,
          bodyClass: info.bodyClass,
          isMobileIndex: info.isMobileIndex,
          forums: info.counts.forums,
        }
        report.checks.sameOriginFetch = summary
        if (res.waf) {
          setStatus(c1Out, 'fail', '命中 WAF 滑块页', summary)
        } else if (info.isMobileIndex) {
          setStatus(c1Out, 'ok', `拿到手机版首页（uid=${info.uid}，板块=${info.counts.forums}）`, summary)
        } else {
          setStatus(
            c1Out,
            report.isMobileUa ? 'fail' : 'warn',
            report.isMobileUa
              ? '移动 UA 但未拿到手机版首页'
              : '桌面 UA 被 302/返回非手机模板（预期现象，看检查 2）',
            summary,
          )
        }
        return { res, info }
      } catch (error) {
        report.checks.sameOriginFetch = { error: String(error) }
        setStatus(c1Out, 'fail', '请求失败', String(error))
        return null
      }
    }

    async function runCheck2(fallbackIndexInfo) {
      if (!getGmXhr()) {
        report.checks.gmMobileUa = { skipped: 'GM.xmlHttpRequest unavailable' }
        setStatus(c2Out, 'warn', 'GM.xmlHttpRequest 不可用（iOS 若检查 1 已通过则无影响）')
        return null
      }
      try {
        const idxRes = await fetchS1ViaGmMobileUa('https://stage1st.com/2b/forum.php?mobile=2')
        const idxInfo = inspectMobileHtml(idxRes.html, idxRes.finalUrl)
        if (idxInfo.uid > 0) detectedUid = idxInfo.uid

        const useMobileFetch = idxInfo.isMobileIndex
          ? fetchS1ViaGmMobileUa
          : fallbackIndexInfo?.isMobileIndex
            ? fetchS1ViaFetch
            : null
        const transportLabel = idxInfo.isMobileIndex ? 'gm_mobile_ua' : 'same_origin_fetch'

        let forumSummary = null
        let threadSummary = null
        const targetFid = idxInfo.firstFid || fallbackIndexInfo?.firstFid || 6

        if (useMobileFetch && targetFid) {
          const fRes = await useMobileFetch(`https://stage1st.com/2b/forum.php?mod=forumdisplay&fid=${targetFid}&mobile=2`)
          const fInfo = inspectMobileHtml(fRes.html, fRes.finalUrl)
          forumSummary = {
            fid: targetFid,
            status: fRes.status,
            waf: fRes.waf,
            isMobileForum: fInfo.isMobileForum,
            threads: fInfo.counts.threads,
            firstTid: fInfo.firstTid,
          }
          if (fInfo.firstTid) {
            const tRes = await useMobileFetch(
              `https://stage1st.com/2b/forum.php?mod=viewthread&tid=${fInfo.firstTid}&mobile=2`,
            )
            const tInfo = inspectMobileHtml(tRes.html, tRes.finalUrl)
            threadSummary = {
              tid: fInfo.firstTid,
              status: tRes.status,
              waf: tRes.waf,
              isMobileThread: tInfo.isMobileThread,
              posts: tInfo.counts.posts,
              samplePid: tInfo.firstPostPid,
              imagesFound: tInfo.sampleImages.length,
            }
            if (tInfo.firstPostPid) {
              samplePost = { tid: fInfo.firstTid, pid: tInfo.firstPostPid, transport: transportLabel }
            }
            sampleImages = tInfo.sampleImages
          }
        }

        const summary = {
          index: {
            status: idxRes.status,
            finalUrl: idxRes.finalUrl,
            waf: idxRes.waf,
            uid: idxInfo.uid,
            bodyClass: idxInfo.bodyClass,
            isMobileIndex: idxInfo.isMobileIndex,
            forums: idxInfo.counts.forums,
          },
          forum: forumSummary,
          thread: threadSummary,
        }
        report.checks.gmMobileUa = summary

        if (idxRes.waf || forumSummary?.waf || threadSummary?.waf) {
          setStatus(c2Out, 'fail', '命中 WAF 滑块页', summary)
        } else if (idxInfo.isMobileIndex && forumSummary?.isMobileForum && threadSummary?.isMobileThread) {
          setStatus(
            c2Out,
            'ok',
            `手机 UA 覆盖成功！首页/列表/帖子全通过（uid=${idxInfo.uid}，楼层=${threadSummary.posts}）`,
            summary,
          )
        } else if (!idxInfo.isMobileIndex && report.isMobileUa && fallbackIndexInfo?.isMobileIndex) {
          setStatus(c2Out, 'warn', 'GM.xmlHttpRequest 未拿手机页，但 iOS 同源 fetch 已可用', summary)
        } else {
          setStatus(c2Out, 'fail', '未能拿到完整手机版页面（检查 UA 覆盖或登录态）', summary)
        }
        return summary
      } catch (error) {
        report.checks.gmMobileUa = { error: String(error) }
        setStatus(c2Out, 'fail', 'GM.xmlHttpRequest 失败', String(error))
        return null
      }
    }

    async function runCheck3() {
      if (!samplePost) {
        report.checks.findpost = { skipped: '未拿到抽样 tid/pid' }
        setStatus(c3Out, 'warn', '跳过：前序检查未获取到抽样帖子 tid/pid')
        return
      }
      const target = `https://stage1st.com/2b/forum.php?mod=redirect&goto=findpost&ptid=${samplePost.tid}&pid=${samplePost.pid}&mobile=2`
      try {
        const res =
          samplePost.transport === 'gm_mobile_ua'
            ? await fetchS1ViaGmMobileUa(target)
            : await fetchS1ViaFetch(target)
        const landed = new URL(res.finalUrl)
        const page = Number.parseInt(landed.searchParams.get('page') || '1', 10) || 1
        const landedTid = Number.parseInt(landed.searchParams.get('tid') || '0', 10) || null
        const ok = !res.waf && (landedTid === samplePost.tid || landed.pathname.includes(`thread-${samplePost.tid}-`))
        const summary = {
          transport: samplePost.transport,
          requested: { tid: samplePost.tid, pid: samplePost.pid },
          status: res.status,
          finalUrl: res.finalUrl,
          parsedPage: page,
          waf: res.waf,
        }
        report.checks.findpost = summary
        setStatus(c3Out, ok ? 'ok' : 'fail', ok ? `重定向定位成功（page=${page}）` : '重定向结果异常', summary)
      } catch (error) {
        report.checks.findpost = { error: String(error) }
        setStatus(c3Out, 'fail', 'findpost 请求失败', String(error))
      }
    }

    async function runCheck4() {
      try {
        const probe = `ok-${Date.now()}`
        const wrote = await gmSet('spike_probe', probe)
        const readBack = await gmGet('spike_probe', '')
        const ok = wrote && readBack === probe
        report.checks.gmStorage = { ok, wrote, matched: readBack === probe }
        setStatus(c4Out, ok ? 'ok' : 'fail', ok ? 'GM.setValue / GM.getValue 读写一致' : 'GM 存储读写失败', report.checks.gmStorage)
      } catch (error) {
        report.checks.gmStorage = { error: String(error) }
        setStatus(c4Out, 'fail', 'GM 存储异常', String(error))
      }
    }

    function runCheck6() {
      c6Imgs.replaceChildren()
      const urls = [
        ...sampleImages,
        'https://static.stage1st.com/image/smiley/face2017/001.png',
      ].filter((u, i, arr) => arr.indexOf(u) === i)

      const results = []
      report.checks.images = results
      setStatus(c6Out, 'warn', `正在加载 ${urls.length} 张测试图…`)

      let done = 0
      const updateSummary = () => {
        if (done < urls.length) return
        const okCount = results.filter((item) => item.ok).length
        setStatus(
          c6Out,
          okCount === urls.length ? 'ok' : okCount > 0 ? 'warn' : 'fail',
          `加载完成：${okCount}/${urls.length} 成功`,
          results,
        )
      }

      for (const url of urls) {
        const box = document.createElement('div')
        box.className = 'img-box'
        const img = document.createElement('img')
        const caption = document.createElement('div')
        caption.textContent = '加载中…'
        img.onload = () => {
          results.push({ url, ok: true, width: img.naturalWidth, height: img.naturalHeight })
          caption.textContent = `✓ ${img.naturalWidth}×${img.naturalHeight}`
          done += 1
          updateSummary()
        }
        img.onerror = () => {
          results.push({ url, ok: false })
          caption.textContent = '✗ 加载失败'
          done += 1
          updateSummary()
        }
        img.src = url
        box.append(img, caption)
        c6Imgs.appendChild(box)
      }
    }

    async function workerFetch(path, init = {}) {
      const origin = workerInput.value.trim().replace(/\/+$/, '')
      const token = tokenInput.value.trim()
      if (!origin) throw new Error('请先填写 Worker Origin')
      const headers = new Headers(init.headers || {})
      if (token) headers.set('x-app-token', token)
      const res = await fetch(`${origin}${path}`, { ...init, headers })
      const text = await res.text()
      let body = null
      try {
        body = text ? JSON.parse(text) : null
      } catch {
        body = text
      }
      return { status: res.status, ok: res.ok, body }
    }

    c5ReadBtn.onclick = async () => {
      c5ReadBtn.disabled = true
      try {
        const health = await workerFetch('/api/health')
        const uid = detectedUid || 1
        const history = await workerFetch('/api/history?limit=1', {
          headers: {
            'x-s1-uid': String(uid),
            'x-reading-schema': READING_SCHEMA_VERSION,
          },
        })
        const summary = {
          workerOrigin: workerInput.value.trim(),
          uidUsed: uid,
          uidSource: detectedUid ? 'detected_from_s1' : 'fallback_1',
          health,
          history: {
            status: history.status,
            ok: history.ok,
            schemaVersion: history.body?.schemaVersion,
            itemCount: Array.isArray(history.body?.items) ? history.body.items.length : null,
            error: history.ok ? undefined : history.body,
          },
        }
        report.checks.workerCorsRead = summary
        const ok = health.ok && history.ok
        setStatus(
          c5Out,
          ok ? 'ok' : 'fail',
          ok ? `CORS 只读往返成功（items=${summary.history.itemCount}）` : 'CORS 只读请求失败（确认 Worker 已部署 CORS 及令牌正确）',
          summary,
        )
      } catch (error) {
        report.checks.workerCorsRead = { error: String(error) }
        setStatus(c5Out, 'fail', 'fetch 跨域失败（可能 Worker 尚未部署 CORS）', String(error))
      } finally {
        c5ReadBtn.disabled = false
      }
    }

    c5WriteBtn.onclick = async () => {
      c5WriteBtn.disabled = true
      try {
        const uid = detectedUid
        if (!uid) {
          setStatus(c5Out, 'warn', '请先运行基础检查拿到真实 uid（未登录不做写入测试）')
          return
        }
        const now = Date.now()
        const id = crypto.randomUUID()
        const payload = {
          fid: 6,
          forumName: 'spike',
          title: 'S0 Spike 测试记录（会自动删除）',
          metadataVersion: { at: now, id },
          openedAt: now,
          read: { at: now, id, replies: 1 },
          position: { at: now, id, pid: 1, floor: 1, page: 1, totalPages: 1 },
        }
        const headers = {
          'content-type': 'application/json; charset=utf-8',
          'x-s1-uid': String(uid),
          'x-reading-schema': READING_SCHEMA_VERSION,
        }
        const put = await workerFetch(`/api/history/${TEST_TID}`, {
          method: 'PUT',
          headers,
          body: JSON.stringify(payload),
          keepalive: true,
        })
        const del = await workerFetch(`/api/history/${TEST_TID}`, {
          method: 'DELETE',
          headers: {
            'x-s1-uid': String(uid),
            'x-reading-schema': READING_SCHEMA_VERSION,
          },
        })
        const summary = { put, delete: del }
        report.checks.workerCorsWrite = summary
        const ok = put.ok && del.ok
        setStatus(c5Out, ok ? 'ok' : 'fail', ok ? 'PUT (keepalive) + DELETE 清理全部成功' : '写入或清理失败', summary)
      } catch (error) {
        report.checks.workerCorsWrite = { error: String(error) }
        setStatus(c5Out, 'fail', 'PUT (keepalive) 跨域失败', String(error))
      } finally {
        c5WriteBtn.disabled = false
      }
    }

    c5GmBtn.onclick = async () => {
      c5GmBtn.disabled = true
      try {
        const origin = workerInput.value.trim().replace(/\/+$/, '')
        const res = await gmRequest({ method: 'GET', url: `${origin}/api/health`, timeout: 10000 })
        const summary = { status: res.status, body: res.responseText }
        report.checks.workerGmHealth = summary
        setStatus(c5Out, res.status === 200 ? 'ok' : 'fail', `GM.xmlHttpRequest 返回 ${res.status}`, summary)
      } catch (error) {
        report.checks.workerGmHealth = { error: String(error) }
        setStatus(c5Out, 'fail', 'GM.xmlHttpRequest 调 Worker 失败', String(error))
      } finally {
        c5GmBtn.disabled = false
      }
    }

    async function runAll() {
      runAllBtn.disabled = true
      samplePost = null
      sampleImages = []
      try {
        const r1 = await runCheck1()
        await runCheck2(r1?.info)
        await runCheck3()
        await runCheck4()
        runCheck6()
      } finally {
        runAllBtn.disabled = false
      }
    }

    runAllBtn.onclick = runAll
    await runAll()
  }

  void main()
})()
