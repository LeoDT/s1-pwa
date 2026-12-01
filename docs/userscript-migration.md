# 油猴脚本迁移方案（进行中：S6 真机试用）

> 状态：**`feat/userscript` 分支已完成 S0–S4，进入双端日常试用（S6）**。生产分支 `main` 仍为 PWA + Worker + D1，验收满意后再执行 S5 服务端清理并合入 `main`。
> 已落地准备：**U06（客户端 `X-S1-Uid`）已合入 `main`**；Worker CORS（`fa9c9fe`）与完整油猴客户端构建（`dist/s1-reader.user.js`）均已在 `feat/userscript` 分支就绪并通过 Firefox + iOS Safari 实测。
> 初稿日期：2026-11-29；修订日期：2026-12-01（记录全端油猴、轻 DOM 接管、双端兼容修复与当前进度）。

## 1. 背景

现有形态是「PWA + Cloudflare Worker 代理 + D1 + 可选家庭代理」：

- PWA 与 S1 不同源，必须由 Worker 转发 HTML、图片、附件，并自建登录与 cookie jar。
- Cloudflare 出口 IP 会触发 S1 的阿里云 ESA 滑块，需要家庭代理完成验证并复用 clearance。
- 维护面包含：代理白名单、WAF 验证、访问令牌、D1 迁移、PWA 构建与 Service Worker。

备选形态是 **iOS Safari + [quoid/userscripts](https://github.com/quoid/userscripts)**：脚本直接运行在 `stage1st.com` 上，同源请求天然带 cookie，使用用户自己的出口 IP，因此可以删掉代理、登录、令牌引导、WAF 与家庭代理这一整套基础设施。

### 已确认的需求取舍

| 项 | 结论 |
|---|---|
| PWA 安装、全屏、离线壳、自动更新 | **可以妥协**，不是硬需求 |
| 跨设备阅读历史 | **核心需求，必须保留** |
| 应用级图片缓存/缓存统计 | **可以删除**，依赖浏览器 HTTP 缓存 |
| 目标平台 | **全端油猴**：iOS Safari（`quoid/userscripts`）+ 桌面 Firefox / Chrome（Tampermonkey） |
| 双形态维护 | 不长期维护 PWA + 油猴双端；验证通过后统一迁到油猴 |

## 2. 决策摘要

| ID | 决策 | 备注 |
|---|---|---|
| U01 | 采用「完整 SPA 全页接管」形态，而不是渐进增强 S1 原生页面 | 保住现有 UI/手势/键盘/灯箱；代码复用最高 |
| U02 | 脚本匹配 `https://stage1st.com/2b/*`，入口命中时先检查是否为 WAF 滑块页，再接管 | 不盲目 `window.stop()`；确保 S1 人机验证页能正常完成 |
| U03 | 采用**轻 DOM 接管**（移除 S1 样式表、清空 `body`、写入 `#root` 与样式），不用 Shadow DOM | 避开 Tailwind v4 `@property`、`:root`/`rem`、portal、`keyboard.ts` 的 Shadow DOM 兼容坑 |
| U04 | 路由从 browser history 改为 **memory history**，最后路由存 `sessionStorage` | 不污染 S1 URL；沿用现有「固定层级、不堆历史」的导航设计 |
| U05 | **保留 Cloudflare Worker + D1 + `HISTORY_SECRET`**，只替换身份来源 | `userKey` 不变，老历史零迁移 |
| U06 | 身份从「worker 拿 cookie 探针」改为客户端 `X-S1-Uid` 请求头 | ✅ 已实施；uid 来自页面 `discuz_uid`；单用户部署下信任级别与现有令牌一致 |
| U07 | 同步令牌复用现有 `ACCESS_TOKEN`，存入 **GM 存储** | 清网站数据不会丢；每台设备填一次 |
| U08 | 删除 `imageStore` 与 `imgMeta`，图片直接 `<img>` | 依赖浏览器 HTTP 缓存；保留尺寸元数据与省流量模式 |
| U09 | 删除 PWA/Service Worker/`vite-plugin-pwa` | 脚本本身是本地文件；入口页仍需联网，离线冷启动不作为目标 |
| U10 | 删除登录表单、cookie jar、访问令牌引导页、家庭代理与服务端 WAF 桥；**客户端保留轻量 WAF 检测** | 每个设备用各自真实浏览器登录与过滑块；命中 WAF 时引导回原页面验证 |
| U11 | 不提前做「PWA 与油猴双构建」长期抽象 | 验证期间在 `feat/userscript` 分支独立构建，验收后统一切换 |
| U12 | 接受一次性的本地状态重置 | origin 从 Worker 域名变为 `stage1st.com`；远端历史保留 |

## 3. 目标架构

```
iOS Safari（Userscripts） / 桌面 Firefox & Chrome（Tampermonkey）
┌────────────────────────────────────────────────────────────────────┐
│  Userscript（dist/s1-reader.user.js，单文件 IIFE + 内联 CSS）        │
│   ├── WAF 守卫 + 轻 DOM 接管（未激活时挂右下角入口按钮）             │
│   ├── React App（memory 路由 + 复用现有 src/app、components、features）│
│   ├── parser（复用现有 DOMParser + 手机版选择器）                   │
│   ├── S1 传输层：iOS 同源 fetch / 桌面 GM.xmlHttpRequest(手机 UA)   │
│   ├── IndexedDB：progress / outbox / boards / 尺寸元数据            │
│   └── GM 存储：同步令牌 + Worker 地址（清站点数据不丢）              │
└──────────────────────────┬─────────────────────────────────────────┘
                           │ 跨域 fetch + CORS（仅历史与健康检查）
                  ┌────────▼────────┐
                  │ Cloudflare Worker│
                  │  /api/health     │
                  │  /api/history*   │
                  └────────┬─────────┘
                           │
                        ┌──▼──┐
                        │ D1  │  progress（user_key 不变）
                        └─────┘
```

Worker **不再访问 S1**：没有代理、没有 cookie、没有探针、没有 WAF、没有家庭代理。

## 4. 代码复用评估

按现有代码量（`src/` 8,516 行，`server/` 2,167 行，`tests/` 5,686 行）估算：

| 模块 | 行数 | 处理 | 复用度 |
|---|---:|---|---|
| `src/lib/parser/*` | 712 | 原样 | 100% |
| `src/components/*` | 978 | `ProxyImage` 简化；删 `VerificationButton` | ~85% |
| `src/features/{browse,history,boards}` | 2,679 | 只改 `queries.ts` 的 request 函数与少量路由调用 | ~90% |
| `src/lib` 的 hooks / prefs / db / progress / outbox | ~1,700 | 本地进度逻辑原样；`db.ts` 精简 | ~85% |
| `src/app`（Shell / Router / Gate） | 340 | `Gate` 简化，路由换 memory history | ~70% |
| `src/styles/tokens.css` | 190 | 原样（挂到 Shadow DOM） | 100% |
| 传输 / 登录 / 凭证 / 验证 / 家庭代理 | ~1,000 | 重写或删除 | ~10% |
| PWA 构建 | — | 删 `vite-plugin-pwa`，改单文件 `.user.js` | 0% |
| `server/` | 2,167 | 只保留历史 API，约剩 400–500 行 | 0–25% |
| `tests/` | 5,686 | parser/UI/进度测试保留；proxy/waf/D1 相关重写 | ~60% |

净效果：客户端大约 **保留 70%–75%，修改 15% 左右，删除 10%–15%**；服务端减少约 80%。

## 5. 迁移设计

### 5.1 宿主与路由

- 入口：`@match https://stage1st.com/2b/*`，检测启动标记（建议 `?s1r=1` 或 `#s1r`）。
- **WAF 守卫**：在 `DOMContentLoaded`（或检测到正文可用）时先判断当前页是否为阿里云 ESA 滑块页（`aliyunCaptcha` + `renderData`/`requestInfo`）。命中滑块时直接放行，不接管、不 `window.stop()`；用户滑完自动回到同一 URL 后再接管。
- **轻 DOM 接管**（替代 Shadow DOM）：移除 S1 `<head>` 中的 `<link rel="stylesheet">` 与 `<style>`，补齐 `<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5, viewport-fit=cover, interactive-widget=resizes-content">`，清空原页面 `body` 并挂载 `#root` 与打包后的 `<style>`。
  - 好处：Tailwind v4 的 `@property`、`:root`、`rem`、`<dialog>` portal、`ThreadPane` 的 `getElementById`、`keyboard.ts` 的 `dialog[open]` / `isEditableTarget` 全部无需特殊适配。
  - 提供「退出到 S1 原页面」入口：去掉启动标记并刷新回到原站。
- 路由：TanStack Router 使用 memory history；刷新后用 `sessionStorage` 恢复最后的 `/f/...` 或 `/t/...`。
- 放弃 URL 深链分享；需要时提供「复制 S1 原帖链接」。

### 5.2 传输层与双端 UA 策略

把 `src/lib/proxy.ts` 替换为本地传输层：

| 现状 | 油猴 |
|---|---|
| `/api/proxy?u=...`，worker 固定 UA、3xx→JSON、回传 `X-S1-Set-Cookie` | **iOS Safari（已是手机 UA）**：同源 `fetch(url, { credentials: 'same-origin' })`；<br>**桌面 Firefox/Chrome（Tampermonkey）**：`GM.xmlHttpRequest` 覆盖 `User-Agent` 为 `MOBILE_UA`（浏览器自动带同源 S1 cookie 与 WAF clearance） |
| 最多 5 跳手动跟随 | 浏览器 / `GM.xmlHttpRequest` 自动跟随；最终地址用 `response.url` / `finalUrl` |
| `findpost` 靠 worker 返回 `Location` | 跟随重定向后从最终地址取 `page=N`；`pid` 调用方已知，`parseLocatedUrl` 的 fallback 可直接用 |
| `proxyJson` 处理信封 | 直接解析 JSON |
| 服务端 WAF 拦截 | 客户端传输层保留轻量 `isWafChallenge` / `isWafChallengeHtml` 检测，命中时提示「回到 S1 原页面完成人机验证」 |

说明：已在 `home-proxy.md §7` 实测确认两件事——(1) S1 的 `mobile=2` 压不过桌面 UA，桌面 UA 会被 302 到 `mobile=no` 返回桌面 HTML；(2) 阿里云 ESA 的 clearance **不绑定 UA**，桌面浏览器原生完成滑块后，带手机 UA 的请求可直接通过并拿到手机版模板。

受影响调用方（共 6 个）：`queries.ts`、`PostCard.tsx`、`session.ts`、`locate.ts`、`ratings.ts`、`authorStats.ts`。

### 5.3 登录与凭证

- 不实现登录表单。应用从页面/fetch 结果的 `discuz_uid` 判断登录态（复用 `parseUid`）。
- 未登录：游客可读，但不记录/显示历史（沿用现有语义）。
- 会话过期：提示「回 S1 页面登录」，登录后重新检测。
- 删除：`LoginForm`、`cookieJar`、`appToken` 的 IDB 实现、`Gate` 的令牌阻塞逻辑、`contentProxy`、`verification`、`VerificationButton`、`HomeProxySection`。
- `TokenForm` 保留并改名为「同步令牌」，只用于历史同步，不再阻塞阅读。

### 5.4 阅读历史同步（核心）

**关键洞察：不需要重做，也不需要迁移 D1 数据。**

```
现状：  X-S1-Cookie ──► worker 探针 S1 ──► uid ──► HMAC(uid, HISTORY_SECRET)
油猴：  X-S1-Uid    ─────────────────────► uid ──► HMAC(uid, HISTORY_SECRET)
```

`HISTORY_SECRET` 与 `userKey` 不变，因此旧历史原样可读，两台设备可无缝继续。

服务端改动：

| 文件 | 改动 |
|---|---|
| `server/core/identity.ts` | ✅ `x-s1-uid` 优先（正整数校验 + HMAC），`x-s1-cookie` 探针仅作旧客户端回退；S5 删除探针与 isolate LRU |
| `server/core/index.ts` | 只保留 `/api/health`、`/api/history*`；删除 proxy/img/file/config 路由 |
| `server/core/http.ts` | 增加 CORS 与 `OPTIONS`；`checkAppToken` 原样复用 |
| `server/core/{proxy,fetchUpstream,image,file}.ts` | S2 删除 |
| `server/core/{cookies,waf}.ts` | S5 删除（过渡期探针兼容仍需要）；`upstream.ts` 的常量可先保留，S5 后把 `base64UrlEncode` 挪进 `identity.ts` |
| `server/node/*` | 整目录删除（家庭代理不再需要） |
| `server/core/history.ts`、`server/cf/store.ts`、`migrations/` | 完全不动 |
| `wrangler.jsonc` | 去掉静态资源绑定；只留 Worker + D1 |

CORS：

- 允许 `Origin: https://stage1st.com`；`Vary: Origin`。
- 允许头：`x-app-token`、`x-s1-uid`、`x-reading-schema`、`content-type`。
- 允许方法：`GET, PUT, DELETE, OPTIONS`。
- `Access-Control-Max-Age: 86400`，让 `pagehide` 的 `keepalive` PUT 复用已缓存的 preflight。
- 不使用 `Access-Control-Allow-Credentials`（不传 cookie）。

客户端改动：

| 文件 | 改动 |
|---|---|
| `src/lib/historyApi.ts` | ✅ `x-s1-cookie` → `x-s1-uid`（从本地 `Session` 取，无会话直接本地 401）；`x-app-token` 保留 |
| `src/lib/api.ts` | 支持绝对 URL（跨域 Worker）；`ApiError` 保留 |
| `src/lib/appToken.ts` | 改存 GM 存储（`GM.getValue/setValue`），避免清站点数据丢失同步令牌 |
| `src/lib/session.ts` | 删登录；`detectSession` = fetch `forum.php?mobile=2` + `parseUid`，约 30 行 |
| `src/lib/outbox.ts`、`src/lib/progress.ts`、`src/features/progress/*` | 逻辑保留；无令牌时禁用同步 |
| `src/app/gate.tsx` | 不再阻塞阅读；无令牌时本地记录并提示 |

信任模型：单用户部署。持有令牌的人可以声明任意 uid，等同于现在「持有令牌即可使用代理」；不要分享令牌。若将来要多用户，再改为每人一个同步密钥。

### 5.5 图片与附件（简化）

- 删除 `src/lib/imageStore.ts`（210 行）：500MB LRU、7 天 TTL、Cache API、并发队列、blob URL 全部不需要。
- `ProxyImage` 简化为直接 `src={src}`，保留：IntersectionObserver 懒加载、省流量占位、失败重试、尺寸预留、灯箱。
- 保留 `src/lib/imageDimensions.ts`：只存宽高元数据，避免长帖图片撑开导致布局跳动。
- `attachments.ts`：同源 `fetch` 取 blob，保留文件名解析和下载。
- `db.ts`：新 origin 本来就是新库，DB 版本归 1；store 收敛为 `kv`、`progress`、`outbox`、`boards`、`meta`，删除 `jar`、`imgMeta`。
- 设置页删除「图片缓存占用/清空」；保留字号、省流量、尺寸缓存清理（可选）。
- 代价：没有应用级缓存统计、没有离线看图；Safari 可能清缓存或重新下载。外站图本来就不缓存，行为不变。
- 明确不做：同源 fetch + Cache API 的离线图片缓存（除非以后有明确需求）。

### 5.6 打包与分发

- Vite 输出单文件 IIFE，内联 CSS；预计 `.user.js` 约 560 KB（当前构建 JS 528 KB + CSS 32 KB）。
- Userscripts 的 `@resource` 未实现，`@require` 只在保存时下载一次，因此全部内联。
- 元数据草案：

```js
// ==UserScript==
// @name         S1 Reader
// @namespace    https://github.com/leodt/s1-pwa
// @version      0.1.0
// @match        https://stage1st.com/2b/*
// @match        https://stage1st.com/2b
// @run-at       document-end
// @inject-into  content
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.xmlHttpRequest
// @connect      stage1st.com
// @noframes
// ==/UserScript==
```

- 更新：`@updateURL` 在 Userscripts 的实现不完整（issue #248），实际按「重新点安装链接」设计，不假设静默更新。
- 开发：可在本地 Vite 起 dev server，由一个开发用 `.user.js` 注入 `http://localhost:5180/src/main.tsx`；内容请求是同源 fetch，不需要 wrangler；历史接口仍可本地 `wrangler dev`。

## 6. 文件级清单

### 保留（基本原样）

- `src/lib/parser/*`
- `src/lib/{db,prefs,usePrefs,progress,progressEvents,outbox,boards,navigation,links,errors,log,utils,threadOp,lightbox,imageDimensions,use*}.ts`
- `src/components/*`（`ProxyImage` 简化，删 `VerificationButton`）
- `src/features/{browse,boards,history}/*`
- `src/styles/tokens.css`
- `shared/*`
- `server/core/history.ts`、`server/cf/store.ts`、`migrations/*`

### 修改

- `src/main.tsx`：改为挂载到 overlay/Shadow DOM；删除 `pruneImageCache`、`storage.persist`
- `src/app/{shell,router,gate}.tsx`
- `src/lib/{api,appToken,historyApi,session,locate,ratings,authorStats,attachments}.ts`
- `src/features/browse/{queries.ts,ThreadPane.tsx}`
- `src/components/{ProxyImage,Dialog,ImageLightbox,states}.tsx`
- `src/features/settings/SettingsSheet.tsx`
- `src/features/auth/TokenForm.tsx`（改为同步令牌）
- `vite.config.ts`、`wrangler.jsonc`、`scripts/preflight.mjs`、`scripts/smoke-e2e.mjs`
- `server/core/{index,identity,http}.ts`、`server/cf/index.ts`

### 删除

- `src/lib/{contentProxy,verification,cookieJar,imageStore}.ts`
- `src/components/VerificationButton.tsx`
- `src/features/auth/LoginForm.tsx`
- `src/features/settings/HomeProxySection.tsx`
- `server/core/{proxy,fetchUpstream,image,file}.ts`
- `server/core/{cookies,waf}.ts`（S5 之后，过渡期保留）
- `server/node/*`
- PWA 资源与 SW 配置（`vite-plugin-pwa`、`public/icons` 中不再使用的项；图标可留给用户脚本 `@icon`）
- 相关测试：`node-proxy`、`node-waf`、`waf`、`content-proxy`、`proxy-routing`、`api-history` 等

## 7. 工作量估算

| 阶段 | 内容 | 人日 |
|---|---|---:|
| S0 | 真机 spike：注入、同源 fetch、overlay、GM 存储、跨域 history 往返 | 1–1.5 |
| S1 | 构建单文件 `.user.js` + overlay/Shadow DOM + memory 路由 + 启动入口 | 2 |
| S2 | 传输层替换、session、`locate`、评分/作者、附件；删除登录/验证/家庭代理 | 2 |
| S3 | 图片缓存简化、DB 精简、设置页清理 | 1 |
| S4 | 历史同步：`identity` 改 uid + CORS + 客户端头 + `keepalive` + 测试 | 2 |
| S5 | 清理 PWA/SW、docs、typecheck、测试迁移 | 1.5–2 |
| S6 | iOS 真机回归：登录过期、长帖、手势、存储清理、双设备 | 3–4 |
| | **合计** | **12.5–16.5** |

按一个人算约 3 周；留 20% buffer 约 3.5–4 周。

## 8. iOS 风险与验证项

| 风险 | 影响 | 处理 |
|---|---|---|
| Safari 扩展不作用于主屏独立 Web App（需真机确认） | 无法像 PWA 一样从主屏全屏启动 | 已接受；从 Safari 书签/快捷指令进入 |
| Safari ITP 的 7 天 script-writable storage 清理 | 本地进度/偏好/图片缓存可能被清 | 同步令牌放 GM 存储；远端历史可恢复；本地镜像可重建 |
| 无 Service Worker | 离线冷启动基本不可用 | 已接受；脚本本身本地，壳启动不依赖网络，但入口页需要网络 |
| 脚本更新手动 | 版本升级要重新安装 | 自用可接受；不假设 `@updateURL` 可靠 |
| 原页面 DOM + overlay 双份内存 | 长帖/多图可能被 Safari 杀标签 | 接管后清空原页面内容；真机压测 |
| 桌面 Safari 不是 iPhone UA | 可能拿到桌面模板 | 依赖 `mobile=2`；真机验证；目标平台是 iOS |
| 子域图片没有 CORS | 无法 fetch 成 blob 做应用缓存 | 直接 `<img>`；不做应用级缓存 |
| `keepalive` 跨域 preflight | pagehide 时最后一次上传可能失败 | `Access-Control-Max-Age` + `outbox` 下次补写 |
| Userscripts 仅 Safari | 其他 iOS 浏览器不可用 | 已接受 |
| 同步令牌泄露 | 他人可读写历史 | 单用户部署；不要分享令牌 |

## 9. Spike 验收清单（已通过）

测试脚本见 `scripts/spike.user.js`（访问 `https://stage1st.com/2b/?s1r_spike=1` 触发），已于 2026-12-01 在本机 Firefox + Tampermonkey 与 iPhone iOS Safari + Userscripts 实测通过（S1 上游图片服务当时偶发异常，单独记录不阻塞）。

### 9.1 实测踩坑与已落地的平台兼容处理

以下 4 项均在真机/桌面实测中暴露并已修复，后续迭代切勿回退：

1. **桌面端 UA 策略（`src/lib/proxy.ts`）**：桌面浏览器同源 `fetch('forum.php?mobile=2')` 会被 S1 302 回 `mobile=no` 返回桌面模板；改由 `GM.xmlHttpRequest` 覆盖 `User-Agent: MOBILE_UA` 发送请求，自动复用浏览器登录态与 ESA clearance，首页/列表/帖子/`findpost` 全通过。
2. **iOS 固定走同源 `fetch`（`src/lib/proxy.ts`、`src/lib/locate.ts`）**：iOS `quoid/userscripts` 的 `GM.xmlHttpRequest` 不会把 302 后的最终地址写回 `finalUrl`，且会触发额外网络权限弹窗；因此移动端 UA 固定走同源 `fetch`，同时 `locate.ts` 增加落地页 HTML 分页解析兜底。
3. **Firefox + Tampermonkey 沙箱 Xray 兼容（`src/app/router.tsx`、`src/lib/api.ts`）**：
   - 跨隔间 Xray 包装的 `URLSearchParams.prototype.entries()` 不可迭代，会触发 TanStack Router 默认 `parseSearch` 报 `TypeError: t.entries() is not iterable` → 改为纯 JS `parseSearchString` / `stringifySearchObject`。
   - 沙箱内 `fetch` 传入 `Headers` 实例或跨域 `keepalive: true` 可能抛 `InvalidStateError` → `api.ts` 将请求头统一转为普通对象，并在 `keepalive` 抛异常时自动降级普通 `fetch`（配合 `outbox` 保底）。
4. **iOS `quoid/userscripts` 注入期兼容（`vite.config.ts`、`src/main.tsx`）**：
   - Vite 8 默认 OXC 压缩器把普通字符串改成反引号模板字面量，产生大量 `` $` `` 与 `$&` 序列，破坏 iOS Userscripts 的注入包装导致解析期静默失效；改为构建阶段关闭 OXC 压缩、用 `esbuild` 压缩为纯 ASCII 并消除 `` $` `` / `$&` / `$'`。
   - 产物顶部补前导分号与外层 `try/catch` 屏幕内报错浮层，并保留 `?s1r_debug=1` 诊断视图以便无 Mac 排查。

## 10. 迁移进度

- **S0** ✅：真机/桌面 spike 验证通过（Firefox + Tampermonkey、iOS Safari + Userscripts），Worker CORS（`fa9c9fe`）就绪。
- **S1** ✅：单文件 IIFE `.user.js` 构建（`vite.config.ts` + `esbuild`）、轻 DOM 接管与 WAF 启动守卫（`src/userscript/host.ts`）、memory 路由与 `sessionStorage` 恢复（`src/app/router.tsx`）。
- **S2** ✅：双端直连传输层（`src/lib/proxy.ts`）、客户端 WAF 识别（`src/lib/waf.ts`）、精简 `session`/`locate`/`attachments`，移除客户端登录表单、cookie jar、家庭代理设置与验证桥接。
- **S3** ✅：删除 `imageStore`、`ProxyImage` 改为原生 `<img>` 直连、精简 `db.ts` 与设置面板。
- **S4** ✅：历史接口 `X-S1-Uid` + Worker CORS + GM 存储同步令牌与 Worker 地址 + `keepalive` 兼容回退。
- **S6** 🔄：**当前阶段**——双端日常试用验证（登录、WAF 恢复、跨设备历史同步、长帖阅读体验）。
- **S5** ⏳：待 S6 验收满意后执行——删除服务端旧代理路由（`server/core/{proxy,fetchUpstream,image,file,cookies,waf}.ts`）、家庭代理（`server/node/*`）、PWA 静态资产与 `wrangler.jsonc` assets 绑定，清理过渡期 cookie 探针并合入 `main`。

每一步均可回滚：D1 结构不变，`main` 分支生产 PWA 在 S5 合入前完全不受影响。

## 11. 明确不做

- 不做离线图片缓存、图片缓存统计、缓存清理 UI。
- 不做应用内 S1 登录表单、formhash、cookie jar、访问令牌代理鉴权。
- 不做服务端 WAF/滑块代理桥与家庭代理。
- 不做油猴脚本的自动静默更新。
- 不长期维护 PWA 与油猴双形态。
- 不支持 iOS 非 Safari 浏览器或 Android。

## 12. 相关文档

- [architecture.md](./architecture.md)：现有代理/请求流与凭证模型（迁移后大部分失效）
- [home-proxy.md](./home-proxy.md)：家庭代理与 WAF 验证（迁移后删除）
- [parser.md](./parser.md)：解析规范（原样复用）
- [data-model.md](./data-model.md)：D1 与客户端存储（D1 不变，客户端 store 精简）
- [roadmap.md](./roadmap.md)：现有 PWA 里程碑
