// Browser Agent accessibility tree generator — isolated-world content script.
// Produces structured text of the page DOM for agent consumption.

declare global {
  interface Window {
    __baElementMap: Record<string, WeakRef<Element>>
    __baRefCounter: number
    __baGenerateA11yTree: (
      filter?: 'all' | 'interactive',
      maxDepth?: number,
      maxChars?: number | null,
      refId?: string | null,
    ) => A11yTreeResult
    __baResolveRef: (refId: string) => ResolveRefResult
    __baSelectRef: (
      refId: string,
      value?: string | null,
      label?: string | null,
    ) => SelectRefResult
  }
}

type ResolveRefResult =
  | { ok: true; x: number; y: number }
  | { ok: false; error: string }

type SelectRefResult =
  | { ok: true; selected: string }
  | { ok: false; error: string }

interface A11yTreeResult {
  pageContent: string
  viewport: { width: number; height: number }
  error?: string
  truncated?: boolean
}

(function buildA11yTree() {
  if (window.__baElementMap) return

  window.__baElementMap = {}
  window.__baRefCounter = 0

  const AUTOFILL_SENSITIVE = new Set([
    'current-password',
    'new-password',
    'one-time-code',
    'cc-number',
    'cc-csc',
    'cc-exp',
    'cc-exp-month',
    'cc-exp-year',
  ])

  const TAG_TO_IMPLICIT_ROLE: Record<string, string> = {
    a: 'link',
    button: 'button',
    h1: 'heading',
    h2: 'heading',
    h3: 'heading',
    h4: 'heading',
    h5: 'heading',
    h6: 'heading',
    img: 'image',
    nav: 'navigation',
    main: 'main',
    header: 'banner',
    footer: 'contentinfo',
    section: 'region',
    article: 'article',
    aside: 'complementary',
    form: 'form',
    table: 'table',
    ul: 'list',
    ol: 'list',
    li: 'listitem',
    label: 'label',
    select: 'combobox',
    textarea: 'textbox',
  }

  const SKIP_TAGS = new Set(['script', 'style', 'meta', 'link', 'title', 'noscript'])

  function classifyRole(el: Element): string {
    const explicit = el.getAttribute('role')
    if (explicit) return explicit.trim().toLowerCase()

    const tag = el.tagName.toLowerCase()

    if (tag === 'input') {
      const inputType = (el.getAttribute('type') || 'text').toLowerCase()
      if (inputType === 'submit' || inputType === 'button' || inputType === 'file') return 'button'
      if (inputType === 'checkbox') return 'checkbox'
      if (inputType === 'radio') return 'radio'
      return 'textbox'
    }

    const cedit = el.getAttribute('contenteditable')
    if (cedit === 'true' || cedit === 'plaintext-only') return 'textbox'

    return TAG_TO_IMPLICIT_ROLE[tag] || 'generic'
  }

  function holdsSensitiveData(el: Element): boolean {
    const inputType = (el.getAttribute('type') || '').toLowerCase()
    if (inputType === 'password' || inputType === 'hidden') return true
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase()
    return [...AUTOFILL_SENSITIVE].some((k) => ac.includes(k))
  }

  function immediateText(el: Element): string {
    let out = ''
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) out += child.textContent
    }
    return out.trim()
  }

  function fullText(el: Element): string {
    return (el.textContent || '').replace(/\s+/g, ' ').trim()
  }

  function extractLabel(el: Element): string {
    const tag = el.tagName.toLowerCase()

    if (tag === 'select') {
      if (holdsSensitiveData(el)) {
        const aria = el.getAttribute('aria-label')?.trim()
        const title = el.getAttribute('title')?.trim()
        const fromFor = el.id
          ? immediateText(
              document.querySelector(`label[for="${CSS.escape(el.id)}"]`) ??
                document.createElement('span'),
            )
          : ''
        return aria || title || fromFor || '[value redacted]'
      }
      const sel = el as HTMLSelectElement
      const chosen = sel.querySelector('option[selected]') || sel.options[sel.selectedIndex]
      return chosen?.textContent?.trim() || ''
    }

    const attrLabel =
      el.getAttribute('aria-label')?.trim() ||
      el.getAttribute('placeholder')?.trim() ||
      el.getAttribute('title')?.trim() ||
      el.getAttribute('alt')?.trim()
    if (attrLabel) return attrLabel

    if (el.id) {
      const forLabel = document.querySelector(`label[for="${CSS.escape(el.id)}"]`)
      if (forLabel) {
        const txt = fullText(forLabel)
        if (txt) return txt
      }
    }

    if (tag === 'input') {
      const inp = el as HTMLInputElement
      const t = (inp.getAttribute('type') || '').toLowerCase()
      if (t === 'submit' && inp.value) return inp.value.trim()
      if (holdsSensitiveData(el)) return inp.value ? '[value redacted]' : ''
      if (inp.value && inp.value.length < 50) return inp.value.trim()
    }

    if (tag === 'textarea') {
      if (holdsSensitiveData(el)) return (el as HTMLTextAreaElement).value ? '[value redacted]' : ''
    }

    if (
      tag === 'button' ||
      tag === 'a' ||
      tag === 'summary' ||
      el.getAttribute('role') === 'button' ||
      el.getAttribute('role') === 'link'
    ) {
      const t = fullText(el)
      if (t) return t
      const svgTitle = el.querySelector('svg title,title')?.textContent?.trim()
      if (svgTitle) return svgTitle
    }

    if (/^h[1-6]$/.test(tag)) {
      return (el.textContent || '').trim().substring(0, 100)
    }

    if (tag === 'img') return ''

    const direct = immediateText(el)
    if (direct.length >= 3) return direct.length > 100 ? direct.substring(0, 100) + '…' : direct
    return ''
  }

  function isInViewport(el: Element): boolean {
    const s = window.getComputedStyle(el)
    if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false
    const he = el as HTMLElement
    return he.offsetWidth > 0 && he.offsetHeight > 0
  }

  function canInteract(el: Element): boolean {
    const tag = el.tagName.toLowerCase()
    if (['a', 'button', 'input', 'select', 'textarea', 'details', 'summary'].includes(tag))
      return true
    if (el.hasAttribute('onclick') || el.hasAttribute('tabindex')) return true
    const role = el.getAttribute('role')
    if (
      role &&
      [
        'button',
        'link',
        'textbox',
        'checkbox',
        'radio',
        'combobox',
        'switch',
        'menuitem',
        'option',
        'tab',
      ].includes(role.trim().toLowerCase())
    )
      return true
    const editable = el.getAttribute('contenteditable')
    if (editable === 'true' || editable === 'plaintext-only') return true
    try {
      const s = window.getComputedStyle(el as HTMLElement)
      if (s.cursor === 'pointer' && !!el.querySelector('svg,path')) return true
    } catch {
      /* best-effort */
    }
    return false
  }

  function hasSemanticMeaning(el: Element): boolean {
    const tag = el.tagName.toLowerCase()
    return /^(h[1-6]|nav|main|header|footer|section|article|aside)$/.test(tag) || el.hasAttribute('role')
  }

  function elementIsWorthShowing(el: Element, filter: string, isSubtreeWalk: boolean): boolean {
    if (SKIP_TAGS.has(el.tagName.toLowerCase())) return false
    if (filter !== 'all' && el.getAttribute('aria-hidden') === 'true') return false
    if (filter !== 'all' && !isInViewport(el)) return false
    if (filter !== 'all' && !isSubtreeWalk) {
      const r = el.getBoundingClientRect()
      if (
        !(
          r.top < window.innerHeight &&
          r.bottom > 0 &&
          r.left < window.innerWidth &&
          r.right > 0
        )
      )
        return false
    }
    if (filter === 'interactive') return canInteract(el)
    if (canInteract(el) || hasSemanticMeaning(el)) return true
    if (extractLabel(el).length > 0) return true
    const role = classifyRole(el)
    return role !== 'generic' && role !== 'image'
  }

  function getOrCreateRef(el: Element): string {
    for (const key in window.__baElementMap) {
      const entry = window.__baElementMap[key]
      if (entry?.deref() === el) return key
    }
    const newRef = 'ref_' + ++window.__baRefCounter
    window.__baElementMap[newRef] = new WeakRef(el)
    return newRef
  }

  window.__baGenerateA11yTree = function (filter, maxDepth, maxChars, refId) {
    try {
      const outputLines: string[] = []
      const depthLimit = maxDepth ?? 15
      const mode = filter ?? 'all'
      const subtreeOnly = refId != null

      function walkNode(el: Element, indent: number) {
        if (indent > depthLimit || !el || !el.tagName) return
        if (el.id === 'ba-agent-indicator-root') return

        const visible = elementIsWorthShowing(el, mode, subtreeOnly)
        const includeThis = visible || (subtreeOnly && indent === 0)

        if (includeThis) {
          const role = classifyRole(el)
          let label = extractLabel(el)
          const ref = getOrCreateRef(el)

          let line = ' '.repeat(indent) + role
          if (label) {
            label = label.replace(/\s+/g, ' ').substring(0, 100)
            line += ' "' + label.replace(/"/g, '\\"') + '"'
          }
          line += ' [' + ref + ']'

          const href = el.getAttribute('href')
          if (href) line += ' href="' + href + '"'
          const typeAttr = el.getAttribute('type')
          if (typeAttr) line += ' type="' + typeAttr + '"'
          const placeholder = el.getAttribute('placeholder')
          if (placeholder) line += ' placeholder="' + placeholder + '"'

          outputLines.push(line)

          if (el.tagName.toLowerCase() === 'select' && !holdsSensitiveData(el)) {
            for (const opt of Array.from((el as HTMLSelectElement).options)) {
              let optLine = ' '.repeat(indent + 1) + 'option'
              const optText = opt.textContent?.trim() || ''
              if (optText) optLine += ' "' + optText.replace(/"/g, '\\"').substring(0, 100) + '"'
              if (opt.selected) optLine += ' (selected)'
              if (opt.value && opt.value !== optText)
                optLine += ' value="' + opt.value.replace(/"/g, '\\"') + '"'
              outputLines.push(optLine)
            }
          }
        }

        if (el.tagName.toLowerCase() === 'select' && !holdsSensitiveData(el)) return

        if (el.children && indent < depthLimit) {
          const nextIndent = includeThis ? indent + 1 : indent
          for (const child of Array.from(el.children)) {
            walkNode(child, nextIndent)
          }
          const shadow = (el as HTMLElement).shadowRoot
          if (shadow) {
            for (const child of Array.from(shadow.children)) {
              walkNode(child, nextIndent)
            }
          }
        }
      }

      let root: Element | null = document.body
      if (refId) {
        const entry = window.__baElementMap[refId]
        if (!entry) {
          return {
            error: "ref_id '" + refId + "' does not exist or was garbage collected",
            pageContent: '',
            viewport: { width: window.innerWidth, height: window.innerHeight },
          }
        }
        const el = entry.deref()
        if (!el) {
          return {
            error: "ref_id '" + refId + "' has been removed from the DOM",
            pageContent: '',
            viewport: { width: window.innerWidth, height: window.innerHeight },
          }
        }
        root = el
      }

      if (root) walkNode(root, 0)

      for (const key in window.__baElementMap) {
        const entry = window.__baElementMap[key]
        if (entry && !entry.deref()) delete window.__baElementMap[key]
      }

      const fullResult = outputLines.join('\n')
      const viewport = { width: window.innerWidth, height: window.innerHeight }

      if (maxChars != null && fullResult.length > maxChars) {
        return {
          pageContent: fullResult.slice(0, maxChars),
          viewport,
          truncated: true,
        }
      }

      return { pageContent: fullResult, viewport }
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'unknown error'
      throw new Error('Failed to build accessibility tree: ' + msg)
    }
  }

  function firstPositiveRect(el: Element): DOMRect | null {
    try {
      const box = el.getBoundingClientRect()
      if (box.width > 0 && box.height > 0) return box
      const list = el.getClientRects()
      for (let i = 0; i < list.length; i++) {
        const item = list[i]
        if (item && item.width > 0 && item.height > 0) return item
      }
    } catch {
      /* detached SVG / not laid out */
    }
    return null
  }

  function isDisplayHidden(el: Element): boolean {
    let cur: Element | null = el
    while (cur && cur !== document.documentElement) {
      const style = window.getComputedStyle(cur)
      if (style.display === 'none' || style.visibility === 'hidden') return true
      cur = cur.parentElement
    }
    return false
  }

  function scrollTargetIntoView(el: Element): void {
    try {
      ;(el as HTMLElement).scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    } catch {
      /* ignore */
    }
    let parent = el.parentElement
    while (parent && parent !== document.body) {
      const style = window.getComputedStyle(parent)
      if (/(auto|scroll)/.test(style.overflow + style.overflowY + style.overflowX)) {
        try {
          const parentBox = parent.getBoundingClientRect()
          const elBox = el.getBoundingClientRect()
          parent.scrollTop += elBox.top - parentBox.top - parentBox.height / 2 + elBox.height / 2
          parent.scrollLeft += elBox.left - parentBox.left - parentBox.width / 2 + elBox.width / 2
        } catch {
          /* ignore */
        }
      }
      parent = parent.parentElement
    }
  }

  function findVisibleRect(start: Element): DOMRect | null {
    scrollTargetIntoView(start)
    const self = firstPositiveRect(start)
    if (self) return self

    if (start instanceof HTMLOptionElement || start instanceof HTMLOptGroupElement) {
      const select = start.closest('select')
      if (select) {
        const selectBox = firstPositiveRect(select)
        if (selectBox) return selectBox
      }
    }

    const descendants = start.querySelectorAll('*')
    for (let i = 0; i < descendants.length && i < 50; i++) {
      const childBox = firstPositiveRect(descendants[i]!)
      if (childBox) return childBox
    }

    const interactive = start.closest(
      'button,a,[role="button"],[role="link"],[role="option"],[role="menuitem"],input,textarea,select,[contenteditable="true"]',
    )
    if (interactive && interactive !== start) {
      const interactiveBox = firstPositiveRect(interactive)
      if (interactiveBox) return interactiveBox
    }

    let parent = start.parentElement
    let depth = 0
    while (parent && depth < 6) {
      const parentBox = firstPositiveRect(parent)
      if (parentBox) return parentBox
      parent = parent.parentElement
      depth += 1
    }
    return null
  }

  window.__baResolveRef = function (refId) {
    const entry = window.__baElementMap[refId]
    if (!entry) {
      return { ok: false, error: "ref_id '" + refId + "' does not exist or was garbage collected" }
    }
    const node = entry.deref()
    if (!node) {
      return { ok: false, error: "ref_id '" + refId + "' has been removed from the DOM" }
    }
    if (isDisplayHidden(node)) {
      return {
        ok: false,
        error:
          "ref_id '" +
          refId +
          "' is not visible (hidden or collapsed). Open the control if it is a dropdown, then call page_read and click a currently visible element.",
      }
    }
    if (node instanceof HTMLOptionElement) {
      const select = node.closest('select')
      if (select) {
        select.value = node.value
        node.selected = true
        select.dispatchEvent(new Event('input', { bubbles: true }))
        select.dispatchEvent(new Event('change', { bubbles: true }))
      }
    }
    const r = findVisibleRect(node)
    if (!r) {
      return {
        ok: false,
        error:
          "ref_id '" +
          refId +
          "' has no visible bounding box. Call page_read and click a currently visible element.",
      }
    }
    return {
      ok: true,
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
    }
  }

  window.__baSelectRef = function (refId, value, label) {
    const entry = window.__baElementMap[refId]
    if (!entry) {
      return { ok: false, error: "ref_id '" + refId + "' does not exist or was garbage collected" }
    }
    const node = entry.deref()
    if (!(node instanceof HTMLSelectElement)) {
      return { ok: false, error: "ref_id '" + refId + "' is not a <select> element" }
    }
    const options = Array.from(node.options)
    let matched: HTMLOptionElement | undefined
    if (value) {
      matched = options.find((opt) => opt.value === value)
    }
    if (!matched && label) {
      const normalized = label.replace(/\s+/g, ' ').trim()
      matched = options.find((opt) => (opt.textContent || '').replace(/\s+/g, ' ').trim() === normalized)
    }
    if (!matched) {
      return { ok: false, error: 'No matching <option> for value/label on ' + refId }
    }
    node.value = matched.value
    matched.selected = true
    node.dispatchEvent(new Event('input', { bubbles: true }))
    node.dispatchEvent(new Event('change', { bubbles: true }))
    return { ok: true, selected: (matched.textContent || matched.value).trim() }
  }
})()

export {}
