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

桌面应用采用 **SDL**。工具栏由 Skia 绘制，[快捷键](../apps/desktop/src/commands.ts)按窗口处理，编辑操作交给有焦点的地址栏、面板或网页输入框。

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

[每个原生窗口](../apps/desktop/src/main.ts)各有一组标签页，每个标签独立维护导航栈、滚动位置和缩放比例。同一会话的窗口共享[浏览记录与 Cookie](../apps/desktop/src/profile.ts)。普通会话通过系统凭据库保管密钥，密钥不可用时仅在内存中保留本次 Cookie。隐私会话使用独立的内存存储。

附件响应由[桌面下载模块](../apps/desktop/src/downloads.ts)接管。选定位置后，数据流先写入同目录的临时文件，完成后再改名。取消下载或写入失败时删除临时文件，当前页面继续可用。

### 替换一个模块

以更换 JS 引擎为例。新实现按 [ScriptRuntime](../packages/engine/src/runtime/index.ts) 提供脚本求值、事件派发、停止状态和资源释放。每次求值或派发返回前处理完微任务，点击处理函数可以阻止默认行为。页面通过 `RuntimeHost` 提供计时器和导航，脚本通过 `PageDocument` 修改同一份文档。

用 `createEngine({ createRuntime })` 创建实例，将它作为第四个参数传给 `Browser.start`。其他工厂来自 `defaultModules`。[替换测试](../tests/modules.test.ts) 在同一个进程里打开两个页面，检查替换后的脚本只影响其中一个页面。

排版模块也可以单独替换。每帧都包含布局盒和点击区域。默认后端返回绘制指令，Chromium 后端返回整页图像。Skia 把两者中的一种画进窗口，再叠加同一套工具栏。

`network` 与 `dom` 各自独立。`runtime` 与 `render` 都依赖 `dom`，彼此不直接调用。[边界测试](../tests/boundaries.test.ts) 检查模块间的依赖方向和导入路径。将来某个模块需要单独发布时，可以先迁出它的实现，由原入口适配新包。

教学内核运行在 Node.js 进程中，长时间运行的脚本会阻塞窗口。QuickJS 限制单次运行时长和微任务数量。有脚本的文档各自拥有独立的 QuickJS 上下文。

### 内核与第三方库的分工

- **文档与样式。** [parse5](https://parse5.js.org/) 解析 HTML，[PostCSS](https://postcss.org/api/) 读取样式表，遇到语法错误时尝试恢复后续规则。Luma 在独立的 [jsdom 片段](../packages/engine/src/dom/jsdom.ts)中解析行内声明和校验部分属性值。网页脚本只能操作 QuickJS 内的接口对象。
- **布局与绘制。** [Taffy](https://github.com/DioxusLabs/taffy) 负责块级、Flexbox 和 Grid 的盒子尺寸和位置。[taffy-layout](https://github.com/ByteLandTechnology/taffy-layout) 提供 WebAssembly 绑定。Luma 测量文字、计算换行、生成绘制指令与命中区域，再交给 Skia 绘制。
- **脚本与宿主。** [quickjs-emscripten](https://github.com/justjake/quickjs-emscripten) 在 WebAssembly 中运行 QuickJS。Node 的 V8 运行宿主代码。QuickJS 执行网页脚本并保存待执行的 Promise 任务。Luma 决定何时让 QuickJS 消化这些任务。`document.all` 的特殊布尔值和 `typeof` 结果依赖 QuickJS 的 `JS_SetIsHTMLDDA`。升级当前的 0.32.0 绑定时，需按[源码中的构建说明](../packages/engine/src/runtime/html-all.c)同步生成 `html-all.wasm`，并核对[运行时版本](../packages/engine/src/runtime/quickjs.ts)。
- **资源。** [网络模块](../packages/engine/src/network/fetch.ts) 使用 [Node.js fetch](https://nodejs.org/api/globals.html#fetch) 请求主文档和资源。脚本的 [fetch 接口](../packages/engine/src/runtime/network.js) 也通过这层发请求。网络结果作为新任务回到页面，由 QuickJS 处理 Promise 的后续回调。

### 只换文档或排版

用 `pnpm lab` 打开[实验页](../examples/scheduling.html)，再用 `pnpm lab --layout=chromium` 打开第二个窗口。两者共用 QuickJS、事件循环和文档接口。比较同一次点击的输出，可以分别判断问题来自脚本执行顺序、DOM 状态，还是排版结果。

| 选择 | 实际职责 | 不随它变化的部分 |
| --- | --- | --- |
| `--dom=parse5` 或 `--dom=jsdom` | 默认把 HTML 转成 Luma 节点。[jsdom 适配器](../packages/engine/src/dom/jsdom.ts) 直接在 jsdom 文档里执行查询、插入和属性修改，为同一元素保留稳定编号 | [Web API 绑定](../packages/engine/src/runtime/web-api.js) 只通过[宿主接口](../packages/engine/src/runtime/bridge.ts) 访问当前文档。网页拿不到 jsdom 的窗口或 Node 对象 |
| `--layout=taffy` 或 `--layout=chromium` | 默认由 Luma 计算样式和行内换行，Taffy 计算盒子。实验后端把样式、排版和网页绘制交给本机 Chrome | 页面脚本由 QuickJS 执行。命中测试、事件派发、导航和画面提交仍归 Luma |

[排版适配器](../packages/engine/src/render/chromium/renderer.ts) 启动独立的 [Worker](../packages/engine/src/render/chromium/worker.ts)。它使用新建的无界面 Chrome 上下文，禁用网页脚本、Service Worker 和网络访问。[文档副本](../packages/engine/src/render/chromium/projection.ts) 去掉脚本、事件属性和嵌入页面，仅内联加载器已取得的图片。样式与节点坐标由 `DOMSnapshot.captureSnapshot` 读取，图像由 `Page.captureScreenshot` 生成。Luma 按元素编号把坐标关联回可交互的文档。

这个后端适合检查浏览器的 CSS 行为。文档发生变化时需要重新发送副本，画面更新要传输整页图像。脚本在修改后立即读尺寸会同步等待排版。外部字体、动态样式表、iframe 和依赖完整浏览器环境的站点还可能与正常打开的 Chrome 不同。用 `pnpm test:chromium` 单独验证这一后端。

### 打开网页、点击按钮和调整窗口

以默认配置下带有「保存」按钮的网页为例。打开网址时，parse5 先解析完整的 HTML。Luma 从 DOM 中找到普通脚本，把源码交给 QuickJS 执行。点击按钮时，回调把文字改成「保存中」，Promise 微任务又把它改成「完成」。两次写入只触发一次重排。

缩小窗口时，Luma 复用同一份 DOM。示例页面的按钮默认宽 120 px，视口宽度不超过 480 px 时改为占满内容区。窗口缩到 360 px 后，扣除左右各 20 px 的内边距，按钮宽度变为 320 px。

![三种交互在 commit() 汇合，Luma 连接 Taffy 布局、Skia 绘制与 SDL 显示](browser-flow.svg)

### 从网址到第一帧

1. [主文档请求](../packages/engine/src/network/fetch.ts) 处理 HTTP 跳转和字符集，使用最终网址解析相对路径。[浏览器标识](../packages/engine/src/network/identity.ts) 由窗口启动参数选择。主文档、重定向和子资源请求使用同一个 User-Agent，页面将同一字符串传给 QuickJS 的 `navigator.userAgent`。
2. [资源收集](../packages/engine/src/page/resources.ts) 从文档树查找样式、脚本、图片和视频封面。请求可以并发完成，样式表按文档顺序参与级联。静态模块依赖可预取，`import()` 触发按需加载。[QuickJS](../packages/engine/src/runtime/quickjs.ts) 负责链接和执行模块。
3. 在默认的网络文档中，阻塞脚本执行时只能看到已解析位置之前的节点。[文档实现](../packages/engine/src/dom/document.ts) 随脚本执行逐段恢复后面的节点。`openPage` 代码片段直接使用组装好的文档。两种方式都没有实现流式解析或完整的 `async` 时序。
4. [页面调度](../packages/engine/src/page/page.ts) 在每个脚本执行后处理 Promise 任务。普通脚本结束后，文档进入 `interactive`，运行延迟脚本与模块，再派发 `DOMContentLoaded`。进入 `complete` 后派发 `load`，提交首帧。

### 样式与布局的边界

[响应式布局测试](../tests/layout.test.ts) 中，窗口宽 1000 px 时，内容区为窗口宽度的 80%。按 40% 和 60% 分栏，得到 320 px 和 480 px 两列。缩到 600 px 时，媒体查询将内容区改为窗口宽度的 90%，两列合并成宽 540 px 的单栏。

1. [样式计算](../packages/engine/src/render/style.ts) 按选择器最右侧的 ID、类名或标签筛选规则，处理优先级、变量继承、媒体查询和视口单位。逻辑属性按书写模式和方向映射到物理边。Shadow DOM 中还会检查插槽和 `::part()` 暴露的部件。
2. [样式转换](../packages/engine/src/render/taffy.ts) 将支持的属性映射成 Taffy 的节点参数。百分比留给布局阶段根据容器宽度计算。
3. [布局](../packages/engine/src/render/layout.ts) 为可见元素建立布局树。Taffy 询问文字在给定宽度下所需的空间，[行内排版](../packages/engine/src/render/inline.ts) 根据字体、字距和换行点返回宽高。文字分行后，父容器的实际高度才确定。
4. Luma 将局部坐标换算成页面坐标，按[层叠顺序](../packages/engine/src/render/stacking.ts)绘制。二维变换、祖先裁切和滚动偏移同时影响画面与命中测试。[几何读数](../packages/engine/src/page/layout.ts)区分变换后的可见位置和变换前的布局尺寸。

行内布局按字体基线对齐文字和图标。`line-height` 决定行间距，行内链接的点击区域按字体边界、内边距和边框计算。竖排时按可用高度分列，常见汉字直立，拉丁单词整体旋转。`unicode-bidi` 的覆盖方向只影响显示顺序，DOM 文本保留逻辑顺序。

双向文本、竖排标点、表格、复杂背景和 CSS 级联仍有缺口。排查页面差异时，先比较[请求头](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/User-Agent)与响应 HTML，再检查计算样式、节点坐标和最终像素。不同客户端可能收到不同的文档。

### 一次点击如何变成新画面

在实验页中，按钮有两个监听器 A 和 B。A 通过 `Promise.resolve().then(...)` 安排微任务 M。页面上的三个位置由回调实际写入。

![直接点击先执行 A、M、B，脚本调用先执行 A、B、M，最后统一提交画面](click.svg)

1. **找到按钮。** [桌面控制器](../apps/desktop/src/browser.ts) 把窗口坐标转换成页面坐标。[页面](../packages/engine/src/page/page.ts) 用已显示帧的命中区域检查按下和抬起的位置，再由 `dispatch()` 派发点击。
2. **直接点击。** [事件派发](../packages/engine/src/runtime/events.js) 在 A 返回后用 `yield` 把控制权交回宿主。[QuickJS 适配器](../packages/engine/src/runtime/quickjs.ts) 的 `checkpoint()` 调用 `executePendingJobs()` 执行 M，再恢复派发并运行 B。顺序是 A、M、B。
3. **脚本调用。** 另一个按钮的回调调用 `button.click()`。此时外层函数仍在 QuickJS 调用栈上，内部派发连续执行 A 和 B。等外层回调返回，宿主才执行检查，顺序变成 A、B、M。两条路径由[调度测试](../tests/scheduling.test.ts) 对照验证。
4. **测量和提交。** 点击「展开摘要」后，脚本先改类名，再读 `getBoundingClientRect()`。[几何接口](../packages/engine/src/runtime/geometry.js) 通过宿主读取[最新布局](../packages/engine/src/page/layout.ts)。这时脚本已能读到新高度，窗口仍保留上一帧。回调和微任务结束后，`commit()` 才同时更新像素和命中区域。排版期间文档或视口再次变化时，丢弃过期结果。

[宿主任务](../packages/engine/src/page/tasks.ts) 负责计时、动画批次和网络完成通知。约 16 ms 的计时器模拟帧时钟，同一批回调与[脚本动画](../packages/engine/src/runtime/animations.js)共享时间戳。提交前按节点深度递送 `ResizeObserver`，未能在本帧递送的变化留到下一帧。[性能计时](../packages/engine/src/runtime/timing.js)记录首帧提交时间，窗口实际显示还需要 Skia 和 SDL。

[事件顺序测试](../tests/engine.test.ts) 中，点击按钮先注册零延时定时器，再注册 Promise 回调。第一次 [`dispatch()`](../packages/engine/src/page/page.ts) 调用 QuickJS 执行点击处理函数。[运行时](../packages/engine/src/runtime/quickjs.ts) 在返回前调用 `executePendingJobs()`，所以 `commit()` 读到的是 `click promise`。定时器随后从 Node.js 再次进入 `dispatch()`，按钮变为 `click promise timer`。这两次布局可能共用一次窗口刷新。

[脚本预算](../packages/engine/src/runtime/quickjs.ts)按脚本量计算。普通回调上限为 250 到 1000 ms，`DOMContentLoaded` 和观察器批次最多 2000 ms。编译、同步布局另计时间。每次执行最多处理 1024 到 8192 个 Promise 任务。页面关闭会取消定时器。

页面用 `WeakMap` 缓存节点时，缓存值可能又指向节点本身。[弱引用适配](../packages/engine/src/runtime/weak-map.js)把这类值保存在键的私有存储中，避免缓存长期留住已被替换的列表。

`--trace` 只记录页面调用了哪种控制台方法，不输出网页提供的文本。调试受控样例时可以用 `createEngine({ onConsole(level, message) { /* 处理消息 */ } })` 接收简化的消息。每页最多传递 256 条，每条最多 1024 个字符。

### 窗口尺寸与网页缩放

窗口内容区宽 800 px，网页缩放为 125% 时，网页看到的宽度是 640 CSS px。拖动窗口会改变视口宽度，工具栏和标签栏保持原来的大小。鼠标坐标也按相同的比例换算，再加上滚动偏移。

[窗口调度器](../apps/desktop/src/frames.ts)把同一帧内的尺寸变化合并，按最新尺寸调用 [Browser.resize](../apps/desktop/src/browser.ts)。[Page](../packages/engine/src/page/page.ts) 先更新视口和派发 `resize`，再提交新画面。按下鼠标前若尺寸尚未同步，窗口会立即更新画面和点击区域。

默认渲染器为每份文档保留一棵 [Taffy 布局树](../packages/engine/src/render/layout.ts)。每次尺寸变化都重新计算位置和换行。是否需要重建布局树由[样式计算](../packages/engine/src/render/style.ts)和[文档版本](../packages/engine/src/render/renderer.ts)决定。

| 变化 | 处理 |
| --- | --- |
| 容器变宽，子元素宽度为 `50%` | 复用布局树，由 Taffy 按新宽度计算尺寸 |
| 媒体查询改变匹配结果，或样式计算用到了 `vw`、`vh` 等视口尺寸 | 重新计算样式并建树 |
| 脚本修改局部属性 | 更新变更节点和祖先路径，复用样式和子树都未变化的分支。相邻选择器、计数器和固定定位会限制复用 |

[回归测试](../tests/browsing.test.ts)将连续调整尺寸后的坐标与相同尺寸下新建页面的坐标对照。页面关闭或重建布局树时释放旧树。

### 失败边界

脚本的 `fetch` 和 `XMLHttpRequest` 共用[请求队列](../packages/engine/src/page/tasks.ts)。同源允许匿名 GET、HEAD 和带请求体的 POST，最多跟随 20 次同源跳转。POST 限 HTTPS 和本机回环地址，请求体上限 256 KiB。`fetch` 也支持 `manual` 和 `error`。见[独立 HTTP 服务测试](../tests/page-fetch.test.ts)。

[跨源读取](../packages/engine/src/network/fetch.ts)只允许从 HTTPS 页面向符合条件的 HTTPS 域名发送无需预检的 GET 或 HEAD。请求不带凭据，禁止跳转，响应须通过 CORS 校验。该限制也适用于跨源样式、图片和字体。[桌面配置](../apps/desktop/src/profile.ts)允许匿名加载符合条件的跨源经典脚本。单独使用内核时，经典脚本需声明匿名 `crossorigin`。跨源脚本声明完整性校验或要求携带凭据时会被跳过。

每页脚本请求初始额度为同源 64 次、跨源 128 次。共用 8 个并发名额，其中跨源最多 4 个。单次超时 9 秒。响应体先缓冲再交给 QuickJS。JSON 单次上限 4 MiB，JavaScript 2 MiB，其他类型 512 KiB。同源和跨源响应的初始额度分别为 8 MiB 和 4 MiB。

用户按下鼠标、回车或空格时，[页面](../packages/engine/src/page/page.ts)为下一批同源请求补充 8 次和 4 MiB，余额最多恢复到初始额度。按键自动重复、脚本触发的事件和跨源请求都不补充额度。页面关闭时取消进行中的请求。[信号取消](../packages/engine/src/runtime/events.js)先执行内部清理，再派发 `abort`。脚本自行派发同名事件不会取消请求。

普通 JS 异常结束当前回调，已完成的 DOM 修改仍可提交。执行超时会停用当前上下文，重载时重新创建。导航失败保留当前文档，后发的导航会取消尚未完成的请求。

主文档上限 6 MiB，排版文本另限 2,097,152 个 UTF-16 码元。样式表、脚本和搜索描述共用 192 个资源名额，最多并发 12 个。样式表单文件上限 4 MiB、合计 6 MiB，脚本单文件上限 10 MiB、合计 16 MiB。

首次预加载最多取 8 张同源图片和 4 张跨源图片。初始隐藏或超出预加载数量的图片，会在接近视口时进入懒加载队列。[图片调度](../packages/engine/src/page/images.ts)按实际视口和 `srcset` 选图，动态、懒加载和背景图片请求分别限制为 48、64 和 8 个。网络图片单张不超过 1 MiB，全页共 12 MiB。静态位图单边上限 4096 px，单张不超过 4194304 像素。GIF 和静态 SVG 单边上限 2048 px，SVG 文件另限 64 KiB。

[字体加载](../packages/engine/src/render/artwork.ts)支持 WOFF2 和单字体的 TrueType、OpenType 文件。首帧最多预取 3 个文件，其余按需加载。每页最多 16 次请求，并发上限为 3。单个文件最大 1 MiB，合计 2 MiB。[下载层](../packages/engine/src/network/fetch.ts)检查 WOFF2 声明的解压大小或 OpenType 表目录，解码预算为单个 4 MiB，合计 8 MiB。关闭页面或取消加载时释放注册的字体。

[IndexedDB](../packages/engine/src/runtime/database.ts) 用 `fake-indexeddb` 执行事务，通过白名单向 QuickJS 开放操作和事件。同一配置实例可在内存里为最多 64 个来源保留独立数据库。每个来源累计写入预算为 4194304 个序列化码元，包含操作开销。删除数据不返还预算，退出应用后数据丢失。

### 站内搜索

Luma 按提交时的 DOM 顺序收集表单字段。GET 参数写入网址，POST 字段放在请求体里。刷新、恢复标签和跨站跳转都不会重发原 POST 请求体。复制或移动控件后，以当前表单和 `form` 属性为准。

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
- [jsdom · Executing scripts](https://github.com/jsdom/jsdom#executing-scripts)
- [Chrome DevTools Protocol · DOMSnapshot](https://chromedevtools.github.io/devtools-protocol/tot/DOMSnapshot/#method-captureSnapshot)
