# 四个小型浏览器项目的源码导读

从一个现象入手。点击「展开」后，摘要多出两行，下一段文字向下移动。布局决定移动距离，脚本负责改内容，页面调度决定何时显示结果。

下面的链接固定到具体提交。结论来自源码阅读，未编译或运行这些项目。

## 1. 下一段文字为什么会往下移

**[tiny-rendering-engine](https://github.com/woai3c/tiny-rendering-engine) · TypeScript**

从 [src/index.ts](https://github.com/woai3c/tiny-rendering-engine/blob/401e437c8488c24ca96e22413710ad7166318c38/src/index.ts#L1-L5) 可以看到 HTML 解析、CSS 解析、样式树、布局树和绘制五个入口。[中文讲解](https://github.com/woai3c/Front-end-articles/issues/44)和仓库中的阶段分支适合对照阅读。

重点看 [LayoutBox.ts 的子块布局](https://github.com/woai3c/tiny-rendering-engine/blob/401e437c8488c24ca96e22413710ad7166318c38/src/layout/LayoutBox.ts#L122-L139)。每排完一个子块，父块把它占用的高度累加起来。下一个子块按已经占用的高度确定纵坐标。

[painting.ts 的文本绘制](https://github.com/woai3c/tiny-rendering-engine/blob/401e437c8488c24ca96e22413710ad7166318c38/src/painting.ts#L55-L68) 把文本和最大宽度传给一次 `fillText` 调用。要让摘要真正撑高，布局阶段还要测量文本、分行并记录每行的位置。固定行高 24 px，多出两行时，普通文档流中的下一段应下移 48 px。

## 2. 怎么区分算错位置和画错位置

**[Robinson](https://github.com/mbrubeck/robinson) · Rust**

[painting.rs](https://github.com/mbrubeck/robinson/blob/0c700704f962b8f32bca8ebcd8e74d7561591b15/src/painting.rs#L11-L45) 先遍历布局盒，生成按顺序排列的绘制指令，再由画布执行。这里的指令只有纯色矩形，背景和边框都能用它表达。

Luma 的[布局模块](../packages/engine/src/render/layout.ts)还会生成绘制文字的指令。先核对下一段的布局坐标，再核对指令坐标，最后看实际画面。这样可以分别定位换行、绘制顺序和画布缩放问题。

## 3. JS 怎样改到页面上的节点

**[Web Browser Engineering 配套浏览器](https://github.com/browserengineering/book) · Python 与 JavaScript**

[第 9 章的 JS 端](https://github.com/browserengineering/book/blob/43a7f63806a3ba48ceb9521a47bff93ed74748a6/src/runtime9.js#L3-L48) 用编号代表宿主节点，登记事件监听器，并把属性写入交给宿主。[Python 端](https://github.com/browserengineering/book/blob/43a7f63806a3ba48ceb9521a47bff93ed74748a6/src/lab9.py#L31-L87) 维护节点与编号的映射。[点击处理](https://github.com/browserengineering/book/blob/43a7f63806a3ba48ceb9521a47bff93ed74748a6/src/lab9.py#L127-L156) 先用坐标找目标，再派发事件。

两章对同一次写入的处理有一个关键差别。

| 阅读位置 | 修改后的动作 | 连续两次写入的影响 |
| --- | --- | --- |
| [第 9 章](https://github.com/browserengineering/book/blob/43a7f63806a3ba48ceb9521a47bff93ed74748a6/src/lab9.py#L80-L87) | 每次写入 `innerHTML` 都调用 `render()` | 可能重复计算布局 |
| [第 12 章](https://github.com/browserengineering/book/blob/43a7f63806a3ba48ceb9521a47bff93ed74748a6/src/lab12.py#L128-L148) | 写入后标记页面需要更新 | 同一帧之前的修改可以合并 |

继续看[第 12 章的帧调度](https://github.com/browserengineering/book/blob/43a7f63806a3ba48ceb9521a47bff93ed74748a6/src/lab12.py#L258-L296)。页面先处理帧回调，再按标记决定是否重新计算样式、布局和绘制指令。Luma 的[页面调度](../packages/engine/src/page/index.ts)用文档修订号合并同一次点击中的多次 `textContent` 写入。

## 4. 换一个 JS 引擎，哪些部分需要重写

**[Puppy Browser](https://github.com/lmt-swallow/puppy-browser) · Rust 与 V8**

[runtime.rs](https://github.com/lmt-swallow/puppy-browser/blob/e6746a87cfc74f46ffafaf7a7cc8e8fdd96757d3/src/javascript/runtime.rs#L37-L75) 创建 V8 实例和执行上下文。[dom.rs](https://github.com/lmt-swallow/puppy-browser/blob/e6746a87cfc74f46ffafaf7a7cc8e8fdd96757d3/src/javascript/binding/dom.rs#L60-L90) 把 JS 属性连接到 Rust 节点，并在写入后请求重新渲染。再看 [getElementById 的绑定](https://github.com/lmt-swallow/puppy-browser/blob/e6746a87cfc74f46ffafaf7a7cc8e8fdd96757d3/src/javascript/binding/dom.rs#L152-L186)，可以看到网页里熟悉的方法从何而来。

值得保留的边界是引擎负责值和回调，宿主负责节点与页面。引擎专用的对象句柄留在运行时内部，布局模块只读宿主 DOM。

## 复用范围

本导读只引用源码位置。[Robinson](https://github.com/mbrubeck/robinson/blob/0c700704f962b8f32bca8ebcd8e74d7561591b15/LICENSE)、[配套浏览器](https://github.com/browserengineering/book/blob/43a7f63806a3ba48ceb9521a47bff93ed74748a6/LICENSE)和 [Puppy Browser](https://github.com/lmt-swallow/puppy-browser/blob/e6746a87cfc74f46ffafaf7a7cc8e8fdd96757d3/LICENSE) 均可查阅对应版本的许可文件。tiny-rendering-engine 在所查提交中未找到根目录 LICENSE，适合对照阅读，暂不引入其源码或素材。
