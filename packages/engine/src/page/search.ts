import { control, textOf, type CreateDocument, type PageDocument } from '../dom/index.ts'
import { webURL, type NetworkDocument } from '../network/index.ts'
import type { Frame } from '../render/index.ts'

export async function discoverSearch(doc: PageDocument, loader: NetworkDocument, parse: CreateDocument) {
  const link = doc.querySelector('link[rel=search]')?.attrs
  if (!link?.href || link.type !== 'application/opensearchdescription+xml') return
  try {
    const src = webURL(link.href, loader.address)
    if (src.origin !== new URL(loader.address).origin) return
    const xml = await loader.text(src.href, 'opensearch')
    if (!xml || xml.length > 16384 || /<!DOCTYPE/i.test(xml)) return
    const description = parse(xml)
    let template: string | undefined
    try {
      template = description.querySelectorAll('opensearchdescription url')
        .find(node => node.attrs.type === 'text/html' && (node.attrs.method ?? 'get').toLowerCase() === 'get')?.attrs.template
    } finally { description.dispose?.() }
    if (!template || !/\?[\w.-]+=\{searchTerms\}$/.test(template)) return
    const target = webURL(template, src.href)
    const params = [...target.searchParams]
    if (target.origin !== src.origin || target.hash || params.length !== 1 || params[0]?.[1] !== '{searchTerms}') return
    return { target, key: params[0][0], base: loader.address }
  } catch { return }
}

// Only recover a failed search widget when its visible controls, hidden GET form and
// same-origin OpenSearch description agree. Never copy hidden tracking parameters.
export function searchURL(doc: PageDocument, frame: Frame, search: Awaited<ReturnType<typeof discoverSearch>>,
  edited: number | undefined, trigger: number) {
  if (!search || !edited) return
  const fields = frame.targets.filter(box => box.field)
  const buttons = frame.targets.filter(box => control(box.node) === 'submit')
  const field = fields[0]?.node, button = buttons[0]?.node
  if (fields.length !== 1 || buttons.length !== 1 || !field || !button || field.nodeId !== edited) return
  if (trigger !== edited && trigger !== button.nodeId) return
  if (field.attrs.name || !field.value?.trim() || field.attrs.form != null || button.attrs.form != null ||
    doc.hasForm(edited) || doc.hasForm(button.nodeId)) return
  if (!(field.tag === 'textarea' && field.attrs.rows === '1') && field.attrs.type !== 'search') return
  const forms = doc.querySelectorAll('form')
  const form = forms[0]
  if (forms.length !== 1 || !form?.parent || !form.attrs.action ||
    (form.attrs.method ?? 'get').toLowerCase() !== 'get' || frame.boxes.some(box => box.node === form)) return
  const inSection = doc.querySelectorAll('*', form.parent)
  if (!inSection.includes(field) || !inSection.includes(button)) return
  const controls = doc.querySelectorAll('input', form)
  const label = textOf(button).trim()
  if (!label || !controls.some(node => control(node) === 'submit' && node.attrs.value === label)) return
  const input = controls.find(node => control(node) === 'text' && node.attrs.name === search.key)
  if (!input || !doc.hasForm(input.nodeId)) return
  const target = new URL(search.target)
  const action = webURL(form.attrs.action, search.base)
  if (target.origin !== action.origin || target.pathname !== action.pathname) return
  target.searchParams.set(search.key, field.value)
  return target
}
