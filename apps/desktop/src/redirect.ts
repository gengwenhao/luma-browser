import type { Engine } from '@luma/engine'

// This document has no network loader or page scripts. Keep the target URL in the controller.
export function redirectNotice(target: URL, width: number, engine: Engine) {
  const host = target.host.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return engine.openPage(`<!doctype html>
    <title>连接未加密</title>
    <style>
      body { padding: 0 24px; color: #17223d; background: #f6f8ff; }
      main { max-width: 530px; margin: 15vh auto 0; padding: 36px; background: white;
             border: 1px solid #e0e5f2; border-radius: 22px; box-shadow: 0 10px 32px #3246920e; }
      svg { width: 34px; height: 34px; margin-bottom: 20px; }
      h1 { font-size: 26px; font-weight: 700; }
      p { margin-top: 16px; color: #505d77; line-height: 1.7; }
      div { display: flex; gap: 14px; margin-top: 28px; flex-wrap: wrap; }
      button { padding: 11px 20px; border-radius: 11px; background: #475be5; color: #fff; }
      #continue { background: #eff2fb; color: #35436b; }
      @media (max-width: 520px) { main { padding: 22px; margin-top: 24px; } }
    </style>
    <main>
      <svg viewBox="0 0 24 24" stroke="#b46515" stroke-width="1.8" fill="none">
        <path d="M12 2 3 6v6q0 6 9 10 9-4 9-10V6ZM12 8v5m0 3v.2"/>
      </svg>
      <h1>此页面要求切换到 HTTP</h1>
      <p>继续访问 ${host} 时，连接将不再加密。网络中的其他人可能看到网址、搜索词和页面内容。</p>
      <div><button id="back">返回</button><button id="continue">仅这次继续</button></div>
    </main>`, width)
}
