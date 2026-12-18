import type { Engine } from '@luma/engine'

// This document has no network loader or page scripts. Keep the target URL in the controller.
export function redirectNotice(target: URL, width: number, engine: Engine) {
  const host = target.host.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return engine.openPage(`<!doctype html>
    <title>连接未加密</title>
    <style>
      body { padding: 0 24px; color: #203241; }
      main { max-width: 520px; margin: 88px auto 0; }
      h1 { font-size: 26px; font-weight: 700; }
      p { margin-top: 16px; color: #465865; line-height: 1.7; }
      div { display: flex; gap: 14px; margin-top: 28px; flex-wrap: wrap; }
      button { padding: 11px 20px; border-radius: 8px; background: #145f5c; color: #fff; }
      #continue { background: #edf2f4; color: #243b48; }
    </style>
    <main>
      <h1>此页面要求切换到 HTTP</h1>
      <p>继续访问 ${host} 时，连接将不再加密。网络中的其他人可能看到网址、搜索词和页面内容。</p>
      <div><button id="back">返回</button><button id="continue">仅这次继续</button></div>
    </main>`, width)
}
