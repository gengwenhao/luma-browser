# Luma Browser

[GitHub](https://github.com/gengwenhao/luma-browser) · [Gitee](https://gitee.com/gengwenhao/luma-browser) · [MIT](LICENSE)

Luma 是一个用 Node.js 和 TypeScript 编写的教学浏览器。输入一个网址，可以沿着源码追踪 HTML、CSS 和 JavaScript 如何变成窗口里的一帧画面。网络页面和内置文章使用同一套 DOM、脚本调度、布局和绘制代码。

## 下载和启动

[下载桌面版](https://github.com/gengwenhao/luma-browser/releases/latest) 后完整解压。macOS 根据芯片选择 `macOS-arm64` 或 `macOS-x64`，打开 `Luma.app`。Windows x64 保留整个目录，运行 `Luma.exe`。压缩包内含运行时和字体。macOS 版使用临时签名，未经 Apple 公证。Windows 版未做代码签名。系统可能限制运行。

### 从源码启动

使用 pnpm 12。建议使用 Node.js 22.22.2 或更新的 22.x 版本，符合实验页的 jsdom 依赖要求。首次安装需要从 GitHub Releases 下载 SDL 平台库。macOS 从源码启动时用 Xcode 命令行工具编译窗口快捷键模块，下载的桌面版已包含该模块。

```sh
pnpm install --frozen-lockfile
pnpm start
```

启动和新建标签页时会打开本地[起始页](apps/desktop/src/start.html)。在页面中央输入网址可直接访问，输入关键词后按回车或点击箭头会提交到百度。起始页本身不会发起网络请求。

点击地址栏可输入网址或搜索词。网址省略协议时使用 HTTPS。右键点击标签、链接或网页可查看对应操作。标签栏右侧的「⋯」收纳了常用命令。

macOS 上，`⌘W` 关闭当前标签页，`⇧⌘W` 关闭当前窗口，`⌘Q` 退出 Luma。关掉最后一个标签页时，窗口随之关闭，应用保留在程序坞。点击图标或按 `⌘N` 可新建窗口，按 `⇧⌘T` 可恢复刚关闭的普通标签页。

| 操作 | macOS | Windows |
| --- | --- | --- |
| 地址栏、强制搜索 | `⌘L`、`⌘K` | `Ctrl+L`、`Ctrl+K` |
| 新建、关闭、恢复标签页 | `⌘T`、`⌘W`、`⇧⌘T` | `Ctrl+T`、`Ctrl+W`、`Ctrl+Shift+T` |
| 下一页、上一页、最后一个标签 | `⌃Tab`、`⌃⇧Tab`、`⌘9` | `Ctrl+Tab`、`Ctrl+Shift+Tab`、`Ctrl+9` |
| 普通窗口、隐私窗口 | `⌘N`、`⇧⌘N` | `Ctrl+N`、`Ctrl+Shift+N` |
| 后退、前进、刷新 | `⌘[`、`⌘]`、`⌘R` | `Alt+←`、`Alt+→`、`Ctrl+R` |
| 页内查找、下一处、上一处 | `⌘F`、`⌘G`、`⇧⌘G` | `Ctrl+F`、`F3`、`Shift+F3` |
| 放大、缩小、还原 | `⌘+`、`⌘-`、`⌘0` | `Ctrl++`、`Ctrl+-`、`Ctrl+0` |
| 添加或移除书签、书签管理、历史 | `⌘D`、`⌥⌘B`、`⌘Y` | `Ctrl+D`、`Ctrl+Shift+O`、`Ctrl+H` |
| 保存 HTML、下载列表 | `⌘S`、`⇧⌘J` | `Ctrl+S`、`Ctrl+J` |
| 网页源码、QuickJS 控制台 | `⌥⌘U`、`⌥⌘J` | `Ctrl+U`、`Ctrl+Shift+J` |

`Esc` 关闭面板或取消编辑和加载。网页另存为只保存收到的 HTML，不包含外部资源。下载列表中点击文件名可定位文件，移除记录会保留已保存的文件。

普通窗口在本地保存书签、历史、下载记录和加密的持久 Cookie。隐私窗口只在内存中共享本次隐私会话，关闭最后一个隐私窗口后清空。主动下载的文件仍保留在磁盘上。

默认使用带有平台和 Luma 版本号的桌面 User-Agent。部分网站会根据它返回不同的 HTML。使用 `pnpm start --basic www.baidu.com` 可用原来的 `node` 标识打开新窗口，比较两种响应。网站自行决定是否提供简版页面。

## 调度实验

运行 `pnpm lab` 打开 [luma://lab 的源码](examples/scheduling.html)。页面用 jsdom 保存文档，QuickJS 执行网页脚本，Taffy 负责盒子布局。终端同步打印事件、DOM 写入、微任务、布局和画面提交。

1. 点「直接点击」。监听器 A 安排微任务 M。A 返回后 Luma 让 QuickJS 执行 M，然后调用 B。页面显示 **A M B**。
2. 点「脚本调用 .click()」。外层函数还在运行，A 和 B 先后返回，随后才执行 M。页面显示 **A B M**。
3. 点「展开摘要」。脚本改完样式就读取高度。再次收起，三行文字恢复到 66 px。对照[调度关系和源码](docs/architecture.md#一次点击如何变成新画面)，可以看到测量和画面提交发生在不同位置。

本机已安装 Chrome 时，用 `pnpm lab --layout=chromium` 比较同一页的排版。也可用 `LUMA_CHROME_PATH` 指定可执行文件。这个实验后端在独立的离线环境中接收文档副本，关闭页面脚本，返回布局坐标和图像。启动和传输整页像素都有额外开销。默认的 `pnpm start` 仍使用 parse5 和 Taffy，无需 Chrome。

## 支持范围

- **网络**　支持 HTTP 和 HTTPS 导航、重定向、相对链接、后退、前进和刷新。桌面版读取 HTTP(S) 代理环境变量及 macOS 手动代理配置。HTTPS 页面要求跳转到 HTTP 时会提示确认。跨源脚本、样式表、图片和字体受 [HTTPS 与 CORS 限制](docs/architecture.md#失败边界)。
- **渲染**　支持部分 CSS 级联、自定义属性、媒体查询、逻辑尺寸、Flexbox 和 Grid。文字按实际字体分行，支持行内基线对齐和常见中英文竖排。可加载部分 WOFF2、TrueType 和 OpenType 字体，显示 PNG、JPEG、WebP、GIF 静帧、图标和视频封面。滚动时按需加载图片，支持粘性定位、滚动吸附和二维变换。
- **输入**　文本框与 `textarea` 共用单行编辑器。可提交同源 GET 和 URL 编码的 POST 表单。POST 限 HTTPS 和本机回环地址。密码框禁止复制、剪切和 GET 提交。脚本报错时，满足[匹配条件](docs/architecture.md#站内搜索)的单行搜索控件可使用站点声明的 OpenSearch 地址。暂不支持多行编辑。
- **脚本**　QuickJS 执行内联和外部脚本，支持常见的模块依赖、动态 `import()`、事件捕获与冒泡、Promise、定时器和单页应用历史导航。`fetch` 与 `XMLHttpRequest` 默认跟随最多 20 次同源跳转，部分跨源 GET 和 HEAD 也可读取。
- **Web API**　支持常用的 DOM、Shadow DOM、表单、CSSOM、尺寸与可见性观察、性能计时、脚本动画和 Canvas 2D 接口。IndexedDB 使用内存存储。[框架测试](tests/frameworks.test.ts)覆盖 React 和 Vue 接管已有页面、更新列表和提交表单。[接口测试](tests/web-platform.test.ts)验证默认文档与 jsdom 上的常用行为。视频播放、完整的 iframe 环境和 Web Worker 仍未实现。
- **平台**　目标平台为 macOS arm64、macOS x64 和 Windows x64。各版本测试范围见[发行说明](https://github.com/gengwenhao/luma-browser/releases)。应用没有完整的进程隔离，适合受控的学习页面，请勿用于登录或处理敏感信息。

## 单独替换一个模块

桌面窗口位于 [apps/desktop](apps/desktop)，浏览器内核位于 [packages/engine](packages/engine/src)。[createEngine](packages/engine/src/index.ts) 接受五个可选的工厂函数。只提供 `createRuntime` 就能换掉脚本执行器，其余模块仍用默认实现。不同窗口可以同时使用不同的内核实例。

[模块测试](tests/modules.test.ts) 里有一个可以直接运行的例子。用十几行代码给按钮指定位置，再点击它。QuickJS 仍然执行原来的网页脚本，Skia 画出的按钮从红色变为绿色。修改窗口宽度后，测试会检查点击区域是否跟着按钮移动。

```sh
node --test tests/modules.test.ts
```

## 从网址读到页面

1. 在 [浏览器控制器](apps/desktop/src/browser.ts) 的 `open` 处设断点，输入网址。[网络加载器](packages/engine/src/network/fetch.ts) 的 `loadDocument` 返回 HTML、最终地址和受访问策略约束的资源加载方法。
2. [页面入口](packages/engine/src/page/page.ts) 构建文档。[资源收集](packages/engine/src/page/resources.ts) 按文档顺序组织样式和脚本，脚本可同步修改当前文档。
3. [样式计算](packages/engine/src/render/style.ts) 处理选择器和优先级，[样式转换](packages/engine/src/render/taffy.ts) 将尺寸和布局属性传给 Taffy。[布局模块](packages/engine/src/render/layout.ts) 用 Skia 测量文字，按排版结果生成绘制指令。最后由 [Skia](packages/engine/src/render/skia.ts) 画出像素并交给 [SDL 窗口](apps/desktop/src/main.ts)。

[网页交互测试](tests/navigation.test.ts) 用本地 HTTP 服务分别提供 HTML、CSS 和 JS。点击按钮后，脚本修改文字和根元素的类名。测试检查 DOM、背景像素和历史记录。

## 调整窗口大小时会发生什么

[响应式布局样例](tests/layout.test.ts) 在 1000 px 窗口中将 800 px 内容区分成 320 px 和 480 px 两栏。窗口缩窄到 600 px 时，媒体查询将其切换为宽 540 px 的单栏。文字重新换行，图片下移，可点击区域也随之更新。拖动期间会按最新尺寸[重新排版和绘制](docs/architecture.md#窗口尺寸与网页缩放)，无需先松开鼠标。

## 从一次点击读代码

在地址栏输入 `luma://notes/coast` 打开[内置文章](examples/coast.html)，再点击「展开全文」。[页面调度](packages/engine/src/page/page.ts) 用坐标找到按钮，将事件交给 [QuickJS](packages/engine/src/runtime/quickjs.ts)。[Web API](packages/engine/src/runtime/web-api.js) 将两次 `textContent` 写入传给 [DOM](packages/engine/src/dom/document.ts)。同步回调和 Promise 微任务结束后，页面只进行一次重排。

运行 `node --test --test-name-pattern="event loop" tests/engine.test.ts` 可以单独验证[一次点击、Promise 与定时器的执行顺序](tests/engine.test.ts)。计时器由 Node.js 调度，页面通过 `dispatch()` 执行回调，QuickJS 处理 Promise 微任务，最后由 `commit()` 判断是否需要重新布局。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `pnpm start --trace --dom=jsdom --layout=chromium luma://lab` | 各参数可单独使用，打开调度实验并查看调用顺序 |
| `pnpm test:chromium` | 使用本机 Chrome 检查布局、像素、点击、缩放和资源隔离 |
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
- [点击时序图](docs/click.svg) · 直接点击和脚本调用的微任务执行顺序
- [小型浏览器源码导读](docs/reading.md) · 从 TypeScript 布局到 JS 引擎绑定

## 许可

Luma Browser 的源码和内置示例使用 [MIT 许可证](LICENSE)。第三方库和字体沿用各自的许可证。

优先使用系统中文字体，缺少合适的字体时回退到 [Noto Sans SC](https://fontsource.org/fonts/noto-sans-sc)，由 Fontsource 分发，遵循 SIL Open Font License 1.1。许可文本随字体包提供。
