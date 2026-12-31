import { parseArgs } from 'node:util'
import { createChromiumRenderer, createEngine, createJsdomDocument, type TraceStep } from '@luma/engine'
import { configureProxy } from './proxy.ts'

const { values, positionals } = parseArgs({
  options: {
    basic: { type: 'boolean' },
    trace: { type: 'boolean' },
    dom: { type: 'string', default: 'parse5' },
    layout: { type: 'string', default: 'taffy' },
  },
  allowPositionals: true,
})

if (!['parse5', 'jsdom'].includes(values.dom)) throw Error('Expected --dom=parse5 or --dom=jsdom')
if (!['taffy', 'chromium'].includes(values.layout)) throw Error('Expected --layout=taffy or --layout=chromium')

const labels = {
  task: 'Page    进入任务', callback: 'QuickJS 回调返回', microtasks: 'QuickJS 执行微任务',
  write: 'DOM     写入节点', layout: 'Layout  计算布局', commit: 'Page    提交画面',
  request: 'Network 发起请求', console: 'QuickJS 控制台调用', close: 'Page    释放页面',
}
function trace(step: TraceStep) {
  const details = [step.event, step.node != null ? 'node=' + step.node : '',
    step.revision != null ? 'revision=' + step.revision : '', step.count != null ? 'count=' + step.count : '']
  console.log(labels[step.phase], details.filter(Boolean).join(' '))
}

await configureProxy()

export const address = positionals[0]
export const agentMode = values.basic ? 'basic' : 'desktop'
export const engineOptions = {
  createDocument: values.dom === 'jsdom' ? createJsdomDocument : undefined,
  createRenderer: values.layout === 'chromium' ? createChromiumRenderer : undefined,
  trace: values.trace ? trace : undefined,
}
export const engine = createEngine(engineOptions)
if (values.trace) console.log('Luma   DOM=' + values.dom + '  JS=QuickJS  layout=' + values.layout)
