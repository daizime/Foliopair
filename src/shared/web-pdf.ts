export const WEB_FETCH_PARTITION = 'persist:web-fetch'
export const WEB_FETCH_EPHEMERAL_PARTITION = 'web-fetch-ephemeral'
export const WEB_PDF_SETTINGS_KEY = 'web-pdf.settings.v1'

/** 生成免安装的浏览器书签栏脚本，从论文页提取 PDF/标题并唤起 foliopair://open 协议。 */
export function buildFoliopairBookmarklet(): string {
  const body = [
    '(function(){',
    'var m=document.querySelector(\'meta[name="citation_pdf_url"]\');',
    'var l=document.querySelector(\'link[rel="alternate"][type="application/pdf"]\');',
    'var raw=(m&&m.content)||(l&&l.href)||location.href;',
    'var u=location.href;',
    'try{u=new URL(raw,location.href).href;}catch(e){}',
    'var tm=document.querySelector(\'meta[name="citation_title"]\');',
    'var t=((tm&&tm.content)||document.title||"").replace(/\\s+/g," ").trim().slice(0,200);',
    'location.href="foliopair://open?url="+encodeURIComponent(u)+(t?"&title="+encodeURIComponent(t):"");',
    '})()'
  ].join('')
  return `javascript:${body}`
}
