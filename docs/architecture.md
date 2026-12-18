# Luma Browser 内核架构

## 1. 背景

打开一篇本地文章，点击「展开」。按钮变成「收起」，摘要从一行变成三行，下一段向下移动。这个例子把脚本执行、DOM 修改和页面绘制放在同一次操作中。

Luma 使用 Node.js 和 TypeScript，面向 macOS 和 Windows。SDL 提供窗口与输入。[浏览器控制器](../apps/desktop/src/browser.ts) 管理地址栏、历史记录和导航。网络页面和内置文章从 `openPage` 开始共用一套 DOM、脚本调度、布局和绘制代码。

![Luma Browser 教学内核](modules.svg)

## 2. 痛点

如果把文章交给系统 WebView 排版，项目里就看不到文字如何换行、点击落在哪个节点、下一段为什么移动了 48 px。若从窗口、输入法和 JS 解释器开始自研，首个示例就需要同时维护三个独立系统。

教学内核的边界位于**输入事件与像素**之间。桌面库传入鼠标位置和窗口尺寸，接收一帧像素。中间的节点查找、脚本回调、文本换行和绘制顺序都可以独立检查。

## 3. 决策

### 原生窗口与桌面控件

两条路线都能用 TypeScript 操作桌面窗口，均不需要 WebView。区别在于窗口库是否提供可直接使用的文本编辑控件。

| 方案 | 可直接使用 | 需要承担的工作 |
| --- | --- | --- |
| [SDL 窗口](https://github.com/kmamal/node-sdl/blob/v0.11.13/README.md#L22-L30) | 原生窗口、输入、尺寸变化和像素显示 | 没有现成地址栏。需要编辑网址时，还要处理选区、输入法和焦点 |
| [NodeGui 与 Qt 控件](https://docs.nodegui.org/docs/guides/nodegui-architecture/) | 窗口、按钮、[单行输入框](https://docs.nodegui.org/docs/api/generated/classes/qlineedit/) | 需接入 Qt 和定制的 Node.js 运行时 Qode，验证图像传递与分发 |

桌面应用采用 **SDL**。工具栏由 Skia 绘制，地址栏处理整行选择、插入和删除。输入事件按焦点交给地址栏或当前文档。

[SDL 绑定的示例](https://github.com/kmamal/node-sdl/blob/v0.11.13/README.md#L54-L74) 直接接收 Node.js 绘图库生成的 RGBA 像素。这里的 [@napi-rs/canvas](https://github.com/Brooooooklyn/canvas) 通过 Skia 提供文本测量和绘图能力，无需浏览器中的 Canvas 元素。全帧传输便于核对结果，代价是每次更新都要处理整张图。以 1600 × 1200 的实际像素为例，一份 RGBA 缓冲区约占 7.3 MiB，尚未计入额外复制。

### 桌面应用与浏览器内核

仓库使用 [pnpm workspace](https://pnpm.io/workspaces)。桌面应用通过 [@luma/engine](../packages/engine/src/index.ts) 打开页面。内核的五个模块可以脱离窗口测试，跨模块调用统一经过各自的 `index.ts`。

| 入口 | 负责的工作 | 接口 |
| --- | --- | --- |
| [desktop](../apps/desktop/src/browser.ts) | 窗口输入、历史记录、页面和工具栏合成 | `Browser.start` 接收一个 `Engine` |
| [network](../packages/engine/src/network/index.ts) | 请求、重定向、解码、取消和资源范围 | `loadDocument` 返回 `NetworkDocument`，含 HTML、最终地址和资源读取方法 |
| [dom](../packages/engine/src/dom/index.ts) | 节点、文本、属性和文档修订号 | `createDocument` 返回可查询、可修改的 `PageDocument` |
| [runtime](../packages/engine/src/runtime/index.ts) | 执行网页脚本和回调，对接 Web API | `createRuntime` 接收文档和 `RuntimeHost`，返回 `ScriptRuntime` |
| [render](../packages/engine/src/render/index.ts) | 计算样式、测量文字和排版 | `createRenderer` 返回按视口尺寸生成 [Frame](../packages/engine/src/render/frame.ts) 的函数 |
| [page](../packages/engine/src/page/index.ts) | 组织资源、脚本、事件和画面更新 | `createPage` 返回 `Page`，提供点击、输入、缩放和关闭操作 |

### 替换一个模块

以更换 JS 引擎为例。新实现按 [ScriptRuntime](../packages/engine/src/runtime/index.ts) 提供脚本求值、事件派发、停止状态和资源释放。每次求值或派发返回前处理完微任务，点击处理函数可以阻止默认行为。页面通过 `RuntimeHost` 提供计时器和导航，脚本通过 `PageDocument` 修改同一份文档。

用 `createEngine({ createRuntime })` 创建实例，将它作为第四个参数传给 `Browser.start`。其他工厂来自 `defaultModules`。[替换测试](../tests/modules.test.ts) 在同一个进程里打开两个页面，检查替换后的脚本只影响其中一个页面。

排版模块也可以单独替换。新实现生成统一的布局盒、绘制指令和点击区域，原来的 Skia 绘制器继续消费这一帧。更换整个绘图库时，还需适配图片对象、字体测量和桌面的绘图上下文。

`network` 与 `dom` 各自独立。`runtime` 与 `render` 都依赖 `dom`，彼此不直接调用。[边界测试](../tests/boundaries.test.ts) 检查模块间的依赖方向和导入路径。将来某个模块需要单独发布时，可以先迁出它的实现，由原入口适配新包。

教学内核运行在 Node.js 进程中，长时间运行的脚本会阻塞窗口。QuickJS 限制单次运行时长和微任务数量。有脚本的文档各自拥有独立的 QuickJS 上下文。

### 内核与第三方库的分工

- **文档与样式。** 用 [parse5](https://parse5.js.org/) 读 HTML，转换成内核节点。用 [PostCSS](https://postcss.org/api/) 读 CSS 规则，自己处理选择器匹配、优先级、继承和默认值。支持标签、类名、ID、复合选择器、子元素和后代关系。为减少逐节点扫描，按最右侧选择器中的 ID、类名或标签建立索引。匹配结果按优先级和源码顺序合并，文档变更时清空缓存。
- **布局与绘制。** [Taffy](https://github.com/DioxusLabs/taffy) 负责块级、Flexbox 和 Grid 的盒子尺寸和位置。[taffy-layout](https://github.com/ByteLandTechnology/taffy-layout) 提供 WebAssembly 绑定。Luma 测量文字、计算换行、生成绘制指令与命中区域，再交给 Skia 绘制。
- **脚本与宿主。** [quickjs-emscripten](https://github.com/justjake/quickjs-emscripten) 在 WebAssembly 中运行 QuickJS。Node 的 V8 运行宿主代码，QuickJS 执行页面脚本。宿主注册 Web API、执行 Promise 任务并释放对象。
- **资源。** [网络模块](../packages/engine/src/network/fetch.ts) 使用 [Node.js fetch](https://nodejs.org/api/globals.html#fetch) 请求主文档、样式、脚本和图片。网络权限留在加载器中，尚未向网页脚本提供 `fetch`。

### 打开网页、点击按钮和调整窗口

以一个带有「保存」按钮的网页为例。打开网址时，parse5 先解析完整的 HTML。Luma 从 DOM 中找到普通脚本，把源码交给 QuickJS 执行。点击按钮时，回调把文字改成「保存中」，Promise 微任务又把它改成「完成」。两次写入只触发一次重排。

缩小窗口时，Luma 复用同一份 DOM。示例页面的按钮默认宽 120 px，视口宽度不超过 480 px 时改为占满内容区。窗口缩到 360 px 后，扣除左右各 20 px 的内边距，按钮宽度变为 320 px。

![三种交互在 commit() 汇合，Luma 连接 Taffy 布局、Skia 绘制与 SDL 显示](browser-flow.svg)

### 从网址到第一帧

1. [主文档请求](../packages/engine/src/network/fetch.ts) 处理 HTTP 跳转和字符集，使用最终网址解析相对路径。[浏览器标识](../packages/engine/src/network/identity.ts) 由窗口启动参数选择。主文档、重定向和子资源请求使用同一个 User-Agent，页面将同一字符串传给 QuickJS 的 `navigator.userAgent`。
2. [资源收集](../packages/engine/src/page/resources.ts) 从文档树查找 `link`、`style`、`script`、`img` 和 `video` 的封面。请求并发发出，样式表按原顺序参与级联。同源外部脚本带 `defer` 时放在普通脚本之后。解析和资源收集完成后才执行脚本，暂未模拟流式解析和 `async` 的执行时机。
3. [页面调度](../packages/engine/src/page/page.ts) 在脚本执行后处理 Promise 任务，派发 `DOMContentLoaded` 和 `load`，再按当前文档生成第一帧。网络页面与内置文章各有默认样式，作者样式具有更高优先级。

### 样式与布局的边界

[响应式布局测试](../tests/layout.test.ts) 中，窗口宽 1000 px 时，内容区为窗口宽度的 80%。按 40% 和 60% 分栏，得到 320 px 和 480 px 两列。缩到 600 px 时，媒体查询将内容区改为窗口宽度的 90%，两列合并成宽 540 px 的单栏。

1. [样式计算](../packages/engine/src/render/style.ts) 解析样式表，匹配选择器，处理变量继承、媒体查询和视口单位。窗口缩放时复用规则与匹配结果，文档改变后重新匹配。
2. [样式转换](../packages/engine/src/render/taffy.ts) 将支持的属性映射成 Taffy 的节点参数。百分比留给布局阶段根据容器宽度计算。
3. [布局](../packages/engine/src/render/layout.ts) 为可见元素建立布局树。Taffy 询问文字在给定宽度下所需的空间，[行内排版](../packages/engine/src/render/inline.ts) 根据字体、字距和换行点返回宽高。文字分行后，父容器的实际高度才确定。
4. 将每个节点相对父元素的坐标换算成页面坐标。绘制和命中测试共享裁切区域。绘制指令生成后释放本次布局使用的 WebAssembly 对象。

完整 CSS 级联、行内格式化、表格布局和复杂背景仍有缺口。排查页面差异时，先比较[请求头](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/User-Agent)与响应 HTML，再检查计算样式、节点坐标和最终像素。不同客户端可能收到不同的文档。

### 一次点击如何变成新画面

![点击时序与合并更新](click.svg)

1. **打开文档。** 创建文档和独立的 JS 上下文，安装 `document.getElementById`、`textContent` 和 `addEventListener`。文章脚本注册点击回调后绘制首帧。
2. **找到按钮。** 窗口上报指针位置。页面用已显示帧的布局结果做命中测试，确认按下和抬起都落在同一按钮后派发一次 `click`。点击文字也应命中所属按钮。
3. **执行回调。** JS 拿到的对象通过节点编号访问当前文档。回调先改按钮，再改摘要。每次写入后立刻能读到新文本，DOM 修订号随之更新。写入过程只记录变化。
4. **只绘制一次。** 同步回调与 Promise 微任务结束后，页面比较文档与上一帧的版本。内容或视口变化时，重新计算样式、布局和绘制指令，完成后同时切换画面和命中区域。没有变化就复用上一帧。

Node.js 接收窗口事件与计时器回调，QuickJS 执行脚本和 Promise 任务。Luma 负责决定何时派发事件、检查文档版本和提交画面。当前还没有独立的浏览器任务队列，只覆盖 [HTML 事件循环](https://html.spec.whatwg.org/multipage/webappapis.html#event-loops) 的部分行为。

[事件顺序测试](../tests/engine.test.ts) 中，点击按钮先注册零延时定时器，再注册 Promise 回调。第一次 [`dispatch()`](../packages/engine/src/page/page.ts) 调用 QuickJS 执行点击处理函数。[运行时](../packages/engine/src/runtime/quickjs.ts) 在返回前调用 `executePendingJobs()`，所以 `commit()` 读到的是 `click promise`。定时器随后从 Node.js 再次进入 `dispatch()`，按钮变为 `click promise timer`。这两次布局可能共用一次窗口刷新。

[窗口刷新调度](../apps/desktop/src/frames.ts) 在连续缩放时按帧读取最新尺寸。原生窗口持续派发尺寸事件时可以直接绘制，停止拖动后补上最后一次变化。每个页面缓存字宽，滚动时只绘制视口附近的内容。

教学内核采用全页重排。每次执行脚本或点击回调的预算为 150 ms，最多处理 1024 个待执行的 Promise 任务。`setTimeout` 由宿主计时，回调进入单独的任务，结束后按需重排。文档关闭时清除未完成的计时器。

### 失败边界

普通 JS 异常结束当前回调，已完成的 DOM 修改仍可提交。执行超时会停用当前上下文，重载时重新创建。导航失败保留当前文档，后发的导航会取消尚未完成的请求。

主文档上限 2 MiB。样式表、经典脚本和搜索描述共用 12 个请求名额。样式表与脚本的单文件上限为 256 KiB。同源图片先过滤无效和跨域地址，再取前 8 个。图片宽高各不超过 2048 px，单个文件不超过 1 MiB。同源静态 SVG 的上限为 64 KiB。

初次排版前，[资源准备](../packages/engine/src/render/artwork.ts)按样式查找可见图片和文字使用的字体。额外尝试最多 4 个跨站位图和 3 个 WOFF2 字体。跨站样式表、位图和字体使用不带凭据的 HTTPS 请求，禁止重定向，校验响应的 `Access-Control-Allow-Origin`。脚本与搜索描述仍限同源。已注册的字体随页面关闭或加载取消而释放。

### 站内搜索

Luma 按提交时的 DOM 顺序收集 GET 表单字段。复制或移动控件后，以当前表单和 `form` 属性为准。

部分网站把输入区放在表单外，通过脚本发起搜索。[搜索兼容逻辑](../packages/engine/src/page/search.ts)仅在页面脚本报错后启用。页面需提供同源 [OpenSearch 描述](https://developer.mozilla.org/en-US/docs/Web/XML/Guides/OpenSearch)和匹配的隐藏 GET 表单。可见区域只能有一个符合条件的单行输入区和一个提交按钮，按钮文字须与隐藏表单一致。用户输入后按回车或点击按钮，只向声明的同源地址发送关键词。缺少条件时不代为提交。

网页脚本、网站资源和本机窗口仍在同一个应用进程中，适合受控的学习页面。

[脚本跳转](../packages/engine/src/index.ts) 与 HTTP 跳转共用协议检查。页面尝试从 HTTPS 切换到 HTTP 时，桌面端显示[连接提示](../apps/desktop/src/redirect.ts)。选择继续仅允许当前这次跳转，返回时不会发送该请求。

### 跨平台验证

[SDL 绑定 v0.11.13](https://github.com/kmamal/node-sdl/releases/tag/v0.11.13) 有 macOS arm64、macOS x64 和 Windows x64 的预编译附件。该版本未见 Windows ARM64 原生附件。[@napi-rs/canvas 1.2.1](https://registry.npmjs.org/@napi-rs/canvas/1.2.1) 的可选依赖包含上述三个目标。发布附件只能证明存在对应构件，两端的启动、交互和打包仍需分别实测。

- **窗口与输入。** 按窗口逻辑尺寸布局，按实际像素尺寸创建画布。改变系统缩放或移动到另一块显示器后，重新读取两个尺寸。点击使用同一套逻辑坐标，避免重复缩放。见 [SDL 高分屏说明](https://github.com/kmamal/node-sdl/blob/v0.11.13/README.md#L473-L480)。
- **文字。** 优先选用系统字体，缺少合适的中文字体时使用随包分发的 Noto Sans SC。优先比较换行位置、坐标和绘制指令，再比对截图。字体回退和边缘像素差异需单独检查。见 [Skia 文本绘制说明](https://github.com/Brooooooklyn/canvas/blob/040880ce4d72e7353319657d816536878fd478f8/README.md#L149-L161)。
- **分发。** 分别验证依赖安装、窗口启动和独立应用启动。SDL 安装阶段需要获取原生库，[下载失败后可能转为本地编译](https://github.com/kmamal/node-sdl/blob/v0.11.13/scripts/install.mjs)。验收需记录系统、处理器架构和缩放比例。

### 分步验收

| 阶段 | 可见结果 | 核对重点 |
| --- | --- | --- |
| 1. 显示静态文章 | 两端原生窗口都能显示标题、摘要和按钮。缩窄窗口，摘要换行，下一段下移 | 相同样例可脱离窗口输出 PNG，断点能看到行宽和坐标 |
| 2. 点击展开 | 样例脚本把按钮改成「收起」，并替换摘要。再次点击恢复 | 固定宽度下从一行变三行，行高 24 px，下一段下移 48 px。两次写入只提交一帧 |
| 3. 调度与重载 | Promise 回调更新正文，重载恢复初始文档 | 核对回调顺序、帧数和页面销毁行为 |
| 4. 网页交互 | 本地 HTTP 服务提供独立的 CSS 和 JS，点击按钮后文字和背景更新 | [网页交互测试](../tests/navigation.test.ts)检查按钮文字、窗口像素与历史记录 |
| 5. 响应式布局 | 从双栏切换为单栏，裁切区域外的元素无法点击 | [布局测试](../tests/layout.test.ts)检查宽度、行高、可见像素和点击坐标 |

## 4. 效能与成本

同一篇文章能用于桌面演示、无窗口回归和源码讲解。定位显示偏差时，可依次比较 DOM 文本、布局坐标、绘制指令与最终像素，无需每次进入窗口层排查。

主要维护成本来自两端原生依赖、字体一致性与 JS 对象生命周期。首轮以两端能否复现同一结果、是否能将异常定位到单一模块为判断依据。若窗口适配长期占用主要开发时间，保留内核和样例，单独调整桌面层。

## 5. 参考

- [四个小型浏览器项目的源码导读](reading.md)
- [Web Browser Engineering · Running Interactive Scripts](https://browser.engineering/scripts.html)
- [Web Browser Engineering · Scheduling Tasks and Threads](https://browser.engineering/scheduling.html)
- [WHATWG DOM Standard](https://dom.spec.whatwg.org/)
- [WHATWG HTML · Event loops](https://html.spec.whatwg.org/multipage/webappapis.html#event-loops)
- [SDL bindings for Node.js](https://github.com/kmamal/node-sdl)
- [QuickJS Emscripten](https://github.com/justjake/quickjs-emscripten)
