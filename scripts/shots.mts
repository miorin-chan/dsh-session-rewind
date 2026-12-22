import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { byLabel, byText, chatNode, click, composer, fixtureText, pointerAway, sendDraft, type Page, type Pilot, type SceneContext } from '@miorin/dsh-plugin-shots'

const composerCard = `[...document.querySelectorAll('[data-composer-card]')].find(e => e.getClientRects().length) ?? null`
const mainPane = `(() => {
  const card = (${composerCard})
  if (!card) return null
  let best = card
  for (let el = card.parentElement; el && el !== document.body; el = el.parentElement) {
    const r = el.getBoundingClientRect()
    if (r.left > 100 && r.width > 0 && r.height > 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight) best = el
  }
  return best
})()`

function stage({ locale, pick }: SceneContext) {
  const first = pick('先核对桌面版的界面与截图。', 'Check the desktop interface and screenshots first.')
  const second = pick('接着准备一份简短的发布说明。', 'Then prepare short release notes.')
  const row = chatNode(second)
  const rewind = `(${row})?.querySelector('[data-dsh-rewind-button]') ?? null`
  return {
    first, second, row, rewind,
    reply: fixtureText(locale).reply,
    success: pick('已回退到此消息，原对话已归档。', 'Rewound to this message.'),
    toast: `(${byText(pick('取消归档', 'Unarchive'), 'button')})?.closest('[role="status"], [role="alert"]') ?? null`,
    bubble: `(${rewind})?.closest('[data-clock="start"]')?.parentElement ?? null`,
    stop: byLabel(pick('停止', 'Stop')),
  }
}

async function prepareRewind(page: Page, { first, second, rewind, reply, stop }: ReturnType<typeof stage>) {
  if (!(await page.eval(`Boolean(${rewind})`))) {
    await sendDraft(page, first)
    await page.waitFor(`Boolean(${chatNode(reply)}) && !(${stop})`)
    await sendDraft(page, second)
  }
  await page.waitFor(`Boolean(${rewind}) && !(${stop})`)
}

const pilot: Pilot = {
  locales: ['zh', 'en'],
  async seed({ home }, { pick }) {
    const patch = join(home, 'profiles/web/cordis.patch.yml')
    await writeFile(patch, (await readFile(patch, 'utf8')).replace('name: Fixture model', `name: ${pick('演示模型', 'Demo model')}`))
  },
  scenes: [{
    id: 'entry',
    async capture(page, context) {
      const { pick } = context
      const scene = stage(context)
      const { second, rewind, bubble } = scene
      await prepareRewind(page, scene)
      const messageBody = `(() => {
        const bubble = ${bubble}
        if (!bubble) return null
        return [...bubble.querySelectorAll('*')].find(el => {
          const rect = el.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0 && el.innerText?.trim() === ${JSON.stringify(second)}
        }) ?? null
      })()`
      assert.notEqual(await page.hover(messageBody), 'not-found')
      const witness = await page.waitFor(`(() => {
        const trigger = ${rewind}
        const message = ${bubble}
        if (!trigger?.matches(':enabled') || !message?.matches(':hover') || !message.innerText.includes(${JSON.stringify(second)})) return false
        const actions = [...trigger.closest('[data-clock="start"]').querySelectorAll('button')].map(b => b.getAttribute('aria-label'))
        if (actions[0] !== ${JSON.stringify(pick('回退', 'Rewind'))} || !actions[1]?.includes(${JSON.stringify(pick('复制', 'Copy'))})) return false
        return { message: message.innerText.split('\\n').find(line => line === ${JSON.stringify(second)}), actions }
      })()`)
      return { finder: bubble, padding: 12, isolate: true, witness }
    },
  }, {
    id: 'main',
    async capture(page, context) {
      const scene = stage(context)
      const { first, second, row, rewind, bubble, success, toast } = scene
      // CDP requires `mobile` on Emulation.setDeviceMetricsOverride, and capture.mts already passes
      // `scale: 2` for non-mobile frames; keeping dpr=1 yields crisp 2x Retina (2000x1080) without 4x doubling.
      await page.session.send('Emulation.setDeviceMetricsOverride', {
        width: 1280, height: 540, deviceScaleFactor: 1, mobile: false,
      })
      await prepareRewind(page, scene)
      assert.notEqual(await page.hover(bubble), 'not-found')
      await click(page, rewind, 'rewind this message')
      await pointerAway(page)
      const witness = await page.waitFor(`(() => {
        const notice = ${toast}
        const draft = [...document.querySelectorAll(${JSON.stringify(composer)})].find(e => e.getClientRects().length)?.innerText.trim()
        const previous = (${chatNode(first)})?.innerText.split('\\n').find(line => line === ${JSON.stringify(first)})
        if (!notice?.innerText.includes(${JSON.stringify(success)}) || draft !== ${JSON.stringify(second)}
          || previous !== ${JSON.stringify(first)} || (${row})) return false
        return { status: notice.innerText.trim().split('\\n').filter(Boolean), draft, previous, removedSourceMessage: true }
      })()`)
      // Toast remains visible for a finite hold interval. Ignore its countdown animation
      // only once the entrance settles so the runner can take a still before it dismisses.
      await page.waitFor(`(() => {
        const notice = (${toast})
        if (!notice) return false
        const animations = notice.getAnimations({ subtree: true }).filter(a => a.playState === 'running')
        if (animations.some(a => Number(a.effect?.getTiming().duration) < 500)) return false
        for (const animation of animations) animation.pause()
        return true
      })()`)
      return { finder: toast, frame: [mainPane, toast], padding: 0, witness }
    },
  }],
}

export default pilot
