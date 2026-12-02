# S1 Reader

Stage1st（Discuz X3.5）只读阅读器：以单文件油猴脚本直接运行在 `https://stage1st.com/2b/*` 上，复用各设备浏览器自身的 S1 登录态与出口 IP，配合轻量 Cloudflare Worker + D1 实现**跨设备阅读历史与续读同步**。

设计文档见 [`docs/`](./docs/)：迁移方案 / 架构 / 设计系统 / 数据模型 / 解析规范 / 导航 / 路线图。

## 目标平台

- **iOS**：Safari + [Userscripts (`quoid/userscripts`)](https://github.com/quoid/userscripts)（走同源 `fetch`）
- **桌面**：Firefox / Chrome + Tampermonkey（通过 `GM.xmlHttpRequest` 携带手机 UA 获取 Discuz 手机版 HTML）

## 构建与安装

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build          # 输出单文件 dist/s1-reader.user.js
```

将生成的 `dist/s1-reader.user.js` 安装到：

- **Firefox / Chrome**：Tampermonkey 新建脚本粘贴保存（或开启下方自动更新后通过内网 URL 直接安装）。
- **iOS Safari**：放到 Userscripts 监控目录（确认扩展名为 `.user.js`），并在 Safari 扩展弹窗确认 **S1 Reader** 已开启；覆盖更新后建议在弹窗里关一次再开以刷新缓存。

### 可选：Tampermonkey 内网自动更新

复制 `.env.example` 为 `.env.local`（已被 `.gitignore` 的 `*.local` 忽略，不会提交进仓库）：

```dotenv
USERSCRIPT_BASE_URL=https://你的内网域名/脚本目录
USERSCRIPT_AUTO_VERSION=1
```

配置后执行 `pnpm build` 会同时生成：

- `dist/s1-reader.meta.js`：轻量头部文件，供 Tampermonkey 定时轮询 `@version`；
- `dist/s1-reader.user.js`：自动注入 `@updateURL`（指向 `s1-reader.meta.js`）与 `@downloadURL`（指向 `s1-reader.user.js`）。

将这两个文件放到内网静态目录（建议启用 HTTPS 并返回 `Cache-Control: no-cache`），浏览器首次访问 `.../s1-reader.user.js` 安装后，后续即可自动检查更新。未配置 `USERSCRIPT_BASE_URL` 时不会写入更新头，也不会输出 `.meta.js`。

### 使用入口

- **直接进入**：收藏并访问 `https://stage1st.com/2b/?s1r=1`（或 `#s1r`）。
- **从原站进入**：浏览任意 S1 正常页面时，右下角会出现「S1 阅读器」悬浮按钮，点击即可按当前板块/帖子进入阅读器。
- **登录与人机验证**：直接在 S1 原页面完成登录与阿里云 ESA 滑块验证；遇到滑块页时脚本自动放行，阅读中途触发 WAF 会自动刷新当前页进入验证（带防循环熔断与原路由恢复）。
- **跨设备历史同步**：打开右上角「设置 → 跨设备历史同步」，填写部署 Worker 时的 `ACCESS_TOKEN`（存入 GM 存储，清站点数据不丢）与 Worker 地址（默认 `https://s1-pwa.leodt2.workers.dev`），点击「测试同步服务连接」确认即可。
- **无 Mac 排查**：访问 `https://stage1st.com/2b/?s1r_debug=1` 会在屏幕顶部显示启动诊断信息；任何初始化或运行时异常也会直接弹红框显示堆栈。

## Worker 跨站历史同步

Cloudflare Worker 仅提供 `/api/health` 与 `/api/history*`（D1 存储 + `Origin: https://stage1st.com` CORS），不再代理任何 S1 内容、图片或静态资源：

- **本地调试**：运行 `pnpm db:local && pnpm dev:api`，在阅读器设置里将同步服务地址临时改为 `http://127.0.0.1:8787`。
- **线上部署**：运行 `pnpm deploy`（先执行构建与预检，再通过 Wrangler 发布 Worker）。

## 环境要求与常用命令

- Node.js 22+（完整测试含 `node:sqlite`，当前在 Node 26 验证）
- pnpm 11（仓库已在 `pnpm-workspace.yaml` 放行 `esbuild` 与 `workerd`）

```bash
pnpm typecheck    # tsc --noEmit
pnpm test         # vitest run（解析器 / 历史 API / CORS / 油猴宿主与传输 / UI 交互）
pnpm build        # 构建单文件 dist/s1-reader.user.js
pnpm preflight    # 部署前本地预检
pnpm deploy       # 构建、预检并部署 Cloudflare Worker
pnpm dev:api      # 本地起 Cloudflare Worker（http://127.0.0.1:8787）
pnpm db:local     # 应用本地 D1 迁移
```

## 安全边界

- S1 登录态完全由浏览器自身管理，脚本不读取、不转发、不存储任何 S1 cookie 或密码。
- 历史同步接口只接收客户端声明的 `X-S1-Uid` 与同步令牌 `X-App-Token`，Worker 使用 `HISTORY_SECRET` 计算 `HMAC(uid)` 分区存入 D1，不落明文身份。
- 帖子正文经 DOMPurify 清洗后由 DOM → React 映射渲染，不使用 `innerHTML`。
- `.dev.vars`、`.env.local` 与 `.wrangler/` 均已 gitignore。

## 目录结构

```text
src/
  app/          Shell / Gate / memory 路由 / 顶栏
  components/   正文渲染、原生图片、灯箱、分页、状态组件
  features/     auth / browse / history / boards / progress / settings / status
  lib/          api / gm / proxy（双端直连）/ waf / workerOrigin / appToken / session / db / parser / progress
  userscript/   WAF 启动守卫、自动刷新熔断、入口按钮与轻 DOM 接管
server/
  core/         纯 Request→Response（健康检查、阅读历史、CORS、鉴权、uid 派生）
  cf/           Cloudflare Worker + D1 适配层
shared/         前后端共享类型与进度合并算法
migrations/     D1 SQL 迁移
scripts/        fixtures / preflight
tests/          解析器夹具、API/CORS 与前端单测
docs/           迁移方案与设计文档
```
