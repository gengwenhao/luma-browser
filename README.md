# Luma Browser

[GitHub](https://github.com/gengwenhao/luma-browser) · [Gitee](https://gitee.com/gengwenhao/luma-browser) · [MIT](LICENSE)

Luma 是一个用 Node.js 和 TypeScript 编写的教学浏览器。输入一个网址，可以沿着源码追踪 HTML、CSS 和 JavaScript 如何变成窗口里的一帧画面。网络页面和内置文章使用同一套 DOM、脚本调度、布局和绘制代码。

## 下载和启动

[下载桌面版](https://github.com/gengwenhao/luma-browser/releases/latest) 后完整解压。macOS 根据芯片选择 `macOS-arm64` 或 `macOS-x64`，打开 `Luma.app`。Windows x64 保留整个目录，运行 `Luma.exe`。压缩包内含运行时和字体。macOS 版使用临时签名，未经 Apple 公证。Windows 版未做代码签名。系统可能限制运行。

### 从源码启动

使用 Node.js 22.18+ 和 pnpm 12。首次安装需要从 GitHub Releases 下载 SDL 平台库。

```sh
pnpm install --frozen-lockfile
pnpm start
```

启动后会打开内置文章《灯塔亮起之前》。点击「展开全文」，摘要变长，下一段随之下移。

点击地址栏或按 `⌘L`（Windows 用 `Ctrl+L`），输入网址后回车。省略协议时使用 HTTPS。`Esc` 取消编辑或加载。也可以用 `pnpm start URL` 直接打开页面。

默认使用带有平台和 Luma 版本号的桌面 User-Agent。部分网站会根据它返回不同的 HTML。使用 `pnpm start --basic www.baidu.com` 可用原来的 `node` 标识打开新窗口，比较两种响应。网站自行决定是否提供简版页面。

## 支持范围

- **网络**　支持 HTTP 和 HTTPS 导航、重定向、后退、前进、刷新、相对链接和同源 GET 表单。经典脚本和静态 SVG 限同源。支持 PNG、JPEG、WebP、视频封面和部分 WOFF2 字体。跨站样式表、位图和字体需要 HTTPS 和服务器明确允许的跨域响应。HTTPS 页面要求跳转到 HTTP 时会提示确认。
- **渲染**　支持部分 CSS 选择器、继承、自定义属性、宽高媒体查询和 `clamp()`。使用 Taffy 计算块级、Flexbox 和 Grid 布局，按实际字体分行，支持基础定位、裁切、线性渐变和居中的 `object-fit`。
- **输入**　文本框与 `textarea` 共用单行编辑器。可用回车提交同源 GET 表单。脚本报错时，满足[匹配条件](docs/architecture.md#站内搜索)的单行搜索控件可使用站点声明的 OpenSearch 地址。暂不支持多行编辑。
- **脚本**　QuickJS 执行内联和同源外部脚本。支持节点查询与插入、文本和属性修改、点击与输入事件、Promise、定时器、`navigator.userAgent`、`performance.now()` 和基础 `location` 导航。尚未实现模块脚本、完整事件传播、页面端 `fetch` 和视频播放。
- **平台**　目标平台为 macOS arm64、macOS x64 和 Windows x64。各版本测试范围见[发行说明](https://github.com/gengwenhao/luma-browser/releases)。应用没有完整的进程隔离，适合受控的学习页面，请勿用于登录或处理敏感信息。

## 单独替换一个模块

桌面窗口位于 [apps/desktop](apps/desktop)，浏览器内核位于 [packages/engine](packages/engine/src)。[createEngine](packages/engine/src/index.ts) 接受五个可选的工厂函数。只提供 `createRuntime` 就能换掉脚本执行器，其余模块仍用默认实现。不同窗口可以同时使用不同的内核实例。

[模块测试](tests/modules.test.ts) 里有一个可以直接运行的例子。用十几行代码给按钮指定位置，再点击它。QuickJS 仍然执行原来的网页脚本，Skia 画出的按钮从红色变为绿色。修改窗口宽度后，测试会检查点击区域是否跟着按钮移动。

```sh
node --test tests/modules.test.ts
```

## 从网址读到页面

1. 在 [浏览器控制器](apps/desktop/src/browser.ts) 的 `open` 处设断点，输入网址。[网络加载器](packages/engine/src/network/fetch.ts) 的 `loadDocument` 返回 HTML、最终地址和同源资源的加载方法。
2. [页面入口](packages/engine/src/page/page.ts) 构建文档。[资源收集](packages/engine/src/page/resources.ts) 按文档顺序组织样式和脚本，脚本可同步修改当前文档。
3. [样式计算](packages/engine/src/render/style.ts) 处理选择器和优先级，[样式转换](packages/engine/src/render/taffy.ts) 将尺寸和布局属性传给 Taffy。[布局模块](packages/engine/src/render/layout.ts) 用 Skia 测量文字，按排版结果生成绘制指令。最后由 [Skia](packages/engine/src/render/skia.ts) 画出像素并交给 [SDL 窗口](apps/desktop/src/main.ts)。

[网页交互测试](tests/navigation.test.ts) 用本地 HTTP 服务分别提供 HTML、CSS 和 JS。点击按钮后，脚本修改文字和根元素的类名。测试检查 DOM、背景像素和历史记录。

## 缩放窗口时会发生什么

[响应式布局样例](tests/layout.test.ts) 在 1000 px 窗口中将 800 px 内容区分成 320 px 和 480 px 两栏。窗口缩窄到 600 px 时，媒体查询将其切换为宽 540 px 的单栏。文字重新换行，图片下移，可点击区域也随之更新。

## 从一次点击读代码

点击主页按钮回到[内置文章](examples/coast.html)，再点击「展开全文」。[页面调度](packages/engine/src/page/page.ts) 用坐标找到按钮，将事件交给 [QuickJS](packages/engine/src/runtime/quickjs.ts)。[Web API](packages/engine/src/runtime/web-api.js) 将两次 `textContent` 写入传给 [DOM](packages/engine/src/dom/document.ts)。同步回调和 Promise 微任务结束后，页面只进行一次重排。

运行 `node --test --test-name-pattern="event loop" tests/engine.test.ts` 可以单独验证[一次点击、Promise 与定时器的执行顺序](tests/engine.test.ts)。计时器由 Node.js 调度，页面通过 `dispatch()` 执行回调，QuickJS 处理 Promise 微任务，最后由 `commit()` 判断是否需要重新布局。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `pnpm render www.baidu.com` | 访问网址，将首帧导出为 `out/page.png` |
| `pnpm render` | 无窗口导出 `out/coast.png` 和 `out/expanded.png` |
| `pnpm check` | 类型检查和自动化测试，网络测试使用临时 HTTP 服务 |
| `pnpm e2e` | 用本地测试页验证桌面窗口、重排、输入和导航，需要图形会话 |
| `pnpm smoke` | 检查文章导出、点击展开、缩窄后跳转，以及返回时正文像素是否恢复 |
| `pnpm qa` | 依次运行 `check`、`e2e` 和 `smoke`，详细输出保存在 `out/qa/` |
| `pnpm qa:cc` | 用已登录的 Claude Code 在临时副本执行 `pnpm qa`，需先在本机安装好依赖 |
| `pnpm package` | 在当前平台打包，解压并复测，输出到 `out/releases/` |
| `pnpm dev` | 监听 TypeScript 模块变化并重启窗口 |

## 构建桌面版

使用带有许可证文件的官方 Node.js 发行版。macOS 需要 Xcode Command Line Tools。Windows x64 需要 .NET Framework 4 的 C# 编译器和系统的 `tar.exe`。打包会启动隐藏窗口，请在图形会话中运行。

[桌面构建流程](.github/workflows/desktop.yml)在三个独立系统上执行测试和打包。工作区的 `private: true` 用来防止向 npm 发布。源码按 MIT 许可公开，桌面包通过 [GitHub](https://github.com/gengwenhao/luma-browser/releases) 和 [Gitee](https://gitee.com/gengwenhao/luma-browser/releases) 分发。维护者可用 `pnpm release` 预览[发布步骤](docs/release.md)。

## 延伸阅读

- [内核架构](docs/architecture.md) · 网络、桌面窗口与内核的五个模块
- [点击时序图](docs/click.svg) · 两次 DOM 写入与一次画面更新
- [小型浏览器源码导读](docs/reading.md) · 从 TypeScript 布局到 JS 引擎绑定

## 许可

Luma Browser 的源码和内置示例使用 [MIT 许可证](LICENSE)。第三方库和字体沿用各自的许可证。

优先使用系统中文字体，缺少合适的字体时回退到 [Noto Sans SC](https://fontsource.org/fonts/noto-sans-sc)，由 Fontsource 分发，遵循 SIL Open Font License 1.1。许可文本随字体包提供。
