// Shared by both directions: content markup, header controls and demo state.
// Only the layout and its CSS differ per direction.
(() => {
  const state = { lang: 'he', style: 'as-written', mode: 'fast', fastBlocked: false, smart: 'claude-haiku', ask: 'claude-fork', auto: true, notice: false, answered: false, plainAsk: false }
  const $ = (s, el = document) => el.querySelector(s)
  const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  const inline = s => esc(s).replace(/`([^`]+)`/g, '<code dir="ltr">$1</code>')
  const pre = s => `<pre dir="ltr" tabindex="0"><code>${esc(s)}</code></pre>`
  const english = s => s.split('```').map((part, i) => i % 2 ? pre(part.trim()) : `<p>${inline(part.trim())}</p>`).join('')
  const d = () => FAKE[state.lang]
  // Anything in the target language gets its direction from the language, never from its first letter.
  const target = (html, cls = '') => `<div class="${cls}" lang="${state.lang}" dir="${d().dir}">${html}</div>`
  const paras = list => list.map(p => `<p>${inline(p)}</p>`).join('')
  const free = () => state.mode === 'fast' && state.style === 'as-written'
  // Apple and a local Ollama cost nothing, so neither triggers the free-to-paid rule.
  const costless = () => free() || state.smart === 'ollama'
  const engine = () => free() ? 'apple' : state.smart
  const foot = text => `<footer class="foot" dir="ltr">${text}</footer>`
  const quota = e => e.startsWith('claude') ? '<span class="tag cost">uses Claude quota</span>' : '<span class="tag zero">no Claude quota</span>'
  const tools = list => `<details class="tools" dir="ltr"><summary>${list.length} tool step${list.length > 1 ? 's' : ''} · ${esc(list.at(-1))}</summary><ul>${list.map(t => `<li><code>${esc(t)}</code></li>`).join('')}</ul></details>`
  const block = (list, extra = '') => `<article class="reply">${target(paras(list) + extra)}${foot(`${engine()}${state.style === 'explain-simply' ? ' · <span lang="' + state.lang + '">' + d().simple + '</span>' : ''} <button type="button" data-act="retry">${engine() === 'apple' ? 'Retry with Smart' : 'Retry'}</button>`)}</article>`
  const fallback = from => `<article class="reply fallback" dir="ltr"><p class="warn">Shown in English: the ${from} translation changed a code block.</p>${english(EN.fallback)}<button type="button" data-act="retry">${from === 'Fast' ? 'Retry with Smart' : 'Retry'}</button></article>`
  const divider = p => `<h3 class="divider" dir="ltr">${esc(p)}</h3>`

  function mirror() {
    const earlier = EN.earlier.map(([p, r]) => `<section class="turn old" dir="ltr">${divider(p)}${english(r)}<button type="button" data-act="translate">Translate</button></section>`).join('')
    const card = `<article class="card"><header dir="ltr"><span class="tag">AskUserQuestion</span> <span class="tag ${state.answered ? 'zero' : 'cost'}">${state.answered ? '✓ answered in terminal' : 'waiting: answer in the terminal'}</span></header>
      ${target(`<p class="small">${d().askHeader}</p><p><strong>${d().askTitle}</strong></p>`)}
      <ul>${d().options.map(([label, text]) => `<li><strong dir="ltr">${label}</strong>${target(`<p>${text}</p>`)}</li>`).join('')}</ul></article>`
    return `${earlier}<section class="turn">${divider(EN.prompt)}
      ${block(d().reply1, pre(d().code))}${tools(EN.tools1)}${fallback('Fast')}${tools(EN.tools2)}${block(d().reply2)}${fallback('Smart')}${card}</section>`
  }

  const q = text => `<article class="q">${target(`<p>${inline(text)}</p>`)}</article>`
  const files = (list, live) => `<ul class="files" dir="ltr">${list.map((f, i) => `<li class="${live && i === list.length - 1 ? 'live' : ''}">${live && i === list.length - 1 ? 'Reading' : 'Read'} <code>${f}</code></li>`).join('')}</ul>`

  function thread() {
    const e = state.ask
    return `${q(d().q1)}<article class="a">${target(paras(d().a1))}${foot(`${e} · 4.2s ·${e === 'agy' ? '' : ' 18,420 tokens ·'} ${quota(e)} <button type="button" data-act="investigate">Investigate in repo</button>`)}</article>
      <p class="divider session" dir="ltr">new session</p>
      ${q(d().q2)}<article class="a inv"><p class="tag" dir="ltr">Investigate · done</p>${files(['server/server.mjs', 'server/ui.html', 'test/server.test.mjs'])}${target(paras(d().a2))}${foot(`claude · 21.7s · 64,100 tokens · ${quota('claude')} · based on the session up to its last saved turn`)}</article>
      ${q(d().q4)}<article class="a inv"><p class="tag" dir="ltr">Investigate · stopped at the tool-step limit</p>${files(['hooks/hooks.json', 'hooks/register.ts'])}${target(paras(d().partial))}${foot(`claude · 60.0s · ${quota('claude')} · based on the session up to its last saved turn`)}</article>
      <article class="confirm" dir="ltr"><p><strong>Investigate can’t reuse the prompt cache.</strong> Estimated input: ~92,000 tokens of Claude quota (approximate).</p><button type="button" data-act="confirm">Run anyway</button> <button type="button" data-act="cancel">Don’t run</button></article>
      ${state.plainAsk
        ? `${q(d().q3)}<article class="a running" dir="ltr"><p class="working">${e} is working…</p><button type="button" data-act="cancel">Cancel</button></article>`
        : `${q(d().q4)}<article class="a inv running"><p class="tag" dir="ltr">Investigate · running</p>${files(['hooks/register.ts', 'server/server.mjs'], true)}<button type="button" data-act="cancel" dir="ltr">Cancel</button></article>`}
      ${q(d().q3)}<p class="small" dir="ltr">Queued: starts when the running answer ends or is cancelled.</p>`
  }

  const select = (key, label, options) => `<label>${label} <select data-set="${key}">${options.map(([v, t]) => `<option value="${v}"${state[key] === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>`
  const controls = {
    language: () => select('lang', 'Language', Object.entries(FAKE).map(([k, v]) => [k, v.name])),
    style: () => select('style', 'Style', [['as-written', 'As written'], ['explain-simply', 'Explain simply']]),
    mode: () => {
      const why = state.style === 'explain-simply' ? 'Requires Smart' : state.fastBlocked ? 'No on-device pack for this language. Download it in System Settings → General → Language & Region → Translation Languages.' : ''
      return `<span class="mode"><span class="seg" role="group" aria-label="Mirror mode">
        <button type="button" data-mode="fast" aria-pressed="${state.mode === 'fast'}" ${why ? 'disabled aria-describedby="why"' : ''}>Fast</button>
        <button type="button" data-mode="smart" aria-pressed="${state.mode === 'smart'}">Smart</button></span>
        ${why ? `<span id="why" class="warn small">Fast unavailable: ${why}</span>` : ''}</span>`
    },
    engines: () => select('smart', 'Smart engine', [['claude-haiku', 'claude-haiku'], ['gemini', 'Gemini API'], ['ollama', 'Ollama (local)']]) +
      select('ask', 'Ask engine', [['claude-fork', 'claude-fork'], ['claude-haiku', 'claude-haiku'], ['gemini', 'Gemini API'], ['agy', 'agy (CLI)']]),
    auto: () => `<label><input type="checkbox" data-set="auto"${state.auto ? ' checked' : ''}> Auto-mirror ${costless() ? '<span class="tag zero">free</span>' : `<span class="tag cost">spends ${state.smart.startsWith('claude') ? 'Claude quota' : 'your ' + state.smart}</span>`}</label>`,
    notice: () => state.notice ? '<p class="notice" role="status">Auto-mirror turned off: the mirror now costs quota. Tick Auto-mirror to opt in.</p>' : '',
    scope: () => state.ask === 'claude-fork' ? '<span class="small">Context: whole session</span>' : '<label>Context <select><option>Latest turn + first request</option><option>Whole session</option></select></label>',
  }
  const composer = () => `<form class="composer">${controls.scope()}<textarea rows="2" lang="${state.lang}" dir="${d().dir}" aria-label="Question"></textarea>
    <span><button type="button">Ask</button> <button type="button">Investigate in repo</button></span></form>`

  // Elements with data-slot="name" are filled by controls[name] or a content renderer.
  const slots = { ...controls, mirror, thread, composer }
  function render() {
    const focused = document.activeElement?.dataset.set ?? document.activeElement?.dataset.mode
    for (const el of document.querySelectorAll('[data-slot]')) el.innerHTML = slots[el.dataset.slot]()
    if (focused) $(`[data-set="${focused}"], [data-mode="${focused}"]`)?.focus()
    for (const el of document.querySelectorAll('[data-demo]')) el.checked = state[el.dataset.demo]
  }
  function change(patch) {
    const wasFree = costless()
    Object.assign(state, patch)
    if (state.style === 'explain-simply' || state.fastBlocked) state.mode = 'smart'
    if ('auto' in patch) state.notice = false
    else if (wasFree && !costless()) { state.auto = false; state.notice = true }
    else if (costless()) state.notice = false
    render()
  }
  document.addEventListener('change', e => {
    const key = e.target.dataset.set ?? e.target.dataset.demo
    if (key) change({ [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value })
  })
  document.addEventListener('click', e => {
    const b = e.target.closest('button')
    if (!b) return
    if (b.dataset.mode) change({ mode: b.dataset.mode })
    else if (b.dataset.act) $('#toast').textContent = `Prototype: “${b.textContent}” does nothing here.`
  })
  const hash = location.hash.slice(1)
  if (FAKE[hash]) state.lang = hash
  render()
})()
