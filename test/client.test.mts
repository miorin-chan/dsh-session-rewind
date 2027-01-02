import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import {
  assertEightLocaleParity,
  createTestContext,
  loadClientBundle,
} from '@miorin/dsh-plugin-test-kit'
import {
  activeSessionRefusal,
  clientRewindBoundary,
  extractMessagePayload,
  fallbackImageName,
  findUserChatNode,
  hasNonTurnActivity,
  inheritedInboxIds,
  isUserChatNode,
  parsePrepareResponse,
  turnOf,
} from '../src/client/content.ts'
import { labels, namespace } from '../src/client/labels.ts'

const LOCALE_TITLES = {
  de: 'Schweigen ist Gold',
  en: 'Left Unsaid',
  es: 'En boca cerrada',
  fr: 'Les écrits attendent',
  ja: '言わぬが花',
  pt: 'Nem dito nem feito',
  ru: 'Пока слово не вылетело',
  zh: '君子未言',
}

const reactStub = {
  useEffect: () => {},
  useLayoutEffect: () => {},
  useRef: current => ({ current }),
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
  useSyncExternalStore: (_sub, getSnapshot) => getSnapshot(),
}
const jsxStub = {
  Fragment: Symbol('Fragment'),
  jsx: (type, props) => ({ type, props }),
  jsxs: (type, props) => ({ type, props }),
}
const domStub = { createPortal: node => node }
const primitivesStub = {
  Button: 'Button',
  IconWarningOutlineRegular: 'IconWarningOutlineRegular',
  Modal: 'Modal',
  Toast: 'Toast',
  Tooltip: 'Tooltip',
}

const loaded = loadClientBundle(new URL('../client.js', import.meta.url), {
  expectedId: '@miorin/dsh-session-rewind',
  react: reactStub,
  jsxRuntime: jsxStub,
  primitives: primitivesStub,
  modules: {
    'react-dom': domStub,
  },
})
const { plugin } = loaded

function makeHarness({
  fetchImpl = async () => new Response('{}', { status: 404 }),
  workspacesState = {
    items: [{ workspaceId: 'ws-1', path: '/repo', sessionIds: ['s-1'] }],
    pinnedSessionIds: [],
    archivedSessionIds: [],
    deletingSessionIds: [],
    capabilities: { sessionDelete: false },
  },
  sessionsById = {
    's-1': { id: 's-1', cwd: '/repo', title: 'Original Chat', projectionValues: { agentPreset: 'coder' } },
  },
  turns = new Map([[1, { end: { seq: 5 } }]]),
  olderPages = [],
  inbox = { 'next-turn': [], 'next-step': [] },
  removeQueueImpl = async () => ({ ok: true, value: { accepted: true } }),
  readAttachmentImpl = async () => ({ ok: false }),
  forkImpl = async () => 's-fork',
  forkBlank = false,
  refreshImpl = async () => {},
  childOpenState = 'open',
  createImpl = async () => 's-fresh',
  archiveImpl = async () => {},
  unarchiveImpl = async () => {},
} = {}) {
  const calls = []
  const removedQueueItems = []
  const draftInitCalls = []
  const focused = []
  const olderQueue = [...olderPages]
  let childInbox = inbox
  let retainedUsingDepth = 0
  let hasMore = olderQueue.length > 0

  const sourceBinding = {
    sessionId: 's-1',
    ctx: { tag: 'source-ctx' },
    session: {
      getSnapshot: () => ({ hasMore, historyLoadStatus: 'idle' }),
      loadOlder: async () => {
        calls.push(['loadOlder'])
        const nextPage = olderQueue.shift()
        hasMore = olderQueue.length > 0
        if (nextPage !== undefined) {
          for (const [k, v] of nextPage) turns.set(k, v)
        }
      },
      readAttachment: readAttachmentImpl,
    },
  }

  const childBinding = id => ({
    sessionId: id,
    ctx: { tag: `child-ctx-${id}` },
    session: {
      getSnapshot: () => ({ openState: childOpenState }),
      projections: {
        faceOf: faceName => ({
          getSnapshot: () => (faceName === 'inbox' ? childInbox : undefined),
        }),
      },
      updateQueue: async (itemId, op) => {
        removedQueueItems.push([itemId, op])
        calls.push(['updateQueue', itemId, op.kind])
        const result = await removeQueueImpl(itemId)
        if (op.kind === 'remove' && result.ok) {
          childInbox = {
            'next-turn': (childInbox['next-turn'] ?? []).filter(i => i.id !== itemId),
            'next-step': (childInbox['next-step'] ?? []).filter(i => i.id !== itemId),
          }
        }
        return result
      },
    },
  })

  const ctx = createTestContext({
    services: {
      sessions: {
        list: { getSnapshot: () => ({ byId: sessionsById }) },
        binding(id) {
          if (id === 's-1') return sourceBinding
          return undefined
        },
        async fork(req) {
          calls.push(['fork', req])
          const id = await forkImpl(req)
          sessionsById[id] = { id, blank: forkBlank }
          return id
        },
        async refresh() {
          calls.push(['refresh'])
          await refreshImpl(sessionsById)
        },
        async create(req) {
          calls.push(['create', req])
          return createImpl(req)
        },
        async using(id, opts, fn) {
          calls.push(['using.enter', id, opts.source, retainedUsingDepth])
          retainedUsingDepth += 1
          try {
            return await fn({
              ready: Promise.resolve(),
              binding: childBinding(id),
            })
          } finally {
            retainedUsingDepth -= 1
            calls.push(['using.exit', id])
          }
        },
      },
      conversation: {
        input: {
          requestDraftInitialization(_binding, opts) {
            draftInitCalls.push(opts)
            calls.push(['draftInit', opts])
            return 'applied'
          },
          for(targetCtx) {
            return {
              tag: targetCtx.tag,
              focus() { focused.push(targetCtx.tag) },
            }
          },
        },
      },
      uiConversation: {
        binding(binding) {
          assert.equal(binding, sourceBinding)
          return {
            target(name) {
              assert.equal(name, 'chat')
              return { getSnapshot: () => ({ timeline: { turns } }) }
            },
          }
        },
      },
      workspaces: {
        list: { getSnapshot: () => workspacesState },
        async insertSessionBefore(workspaceId, childId, anchorId) {
          calls.push(['insertSessionBefore', workspaceId, childId, anchorId])
        },
      },
      uiWorkspace: {
        async pinSession(id) {
          calls.push(['pinSession', id])
        },
        openSession(id) {
          calls.push(['openSession', id, retainedUsingDepth > 0])
        },
        async archiveSession(id, opts) {
          calls.push(['archiveSession', id, opts])
          return archiveImpl(id, opts)
        },
        async unarchiveSession(id) {
          calls.push(['unarchiveSession', id])
          return unarchiveImpl(id)
        },
      },
    },
  })

  const prevFetch = globalThis.fetch
  globalThis.fetch = fetchImpl
  try {
    plugin.apply(ctx)
  } finally {
    globalThis.fetch = prevFetch
  }

  const rowEntry = ctx.slots.require('conversation.chat.user-actions')
  const { controller } = rowEntry.options.inject()
  const overlayComponent = ctx.slots.require('shell.overlay').component
  return {
    ctx,
    calls,
    slots: ctx.slots,
    removedQueueItems,
    draftInitCalls,
    focused,
    controller,
    renderRow: props => rowEntry.component({ controller, t: key => labels.en[key], ...props }),
    renderOverlay: (t = key => labels.en[key]) => overlayComponent({ controller, t }),
    dispose() {
      ctx.disposeSync()
    },
  }
}

function userNode({ turn, seq, content, source = { kind: 'user' } }) {
  return {
    kind: 'user',
    key: `user-${seq}`,
    location: { kind: 'step', turn: { turn }, step: { step: 1 } },
    data: { seq, content, source },
  }
}

test('client plugin registers user-actions list slot without claiming user.before, preserves 8-locale parity/branding, and uses rewind glyph', () => {
  assert.equal(loaded.id, '@miorin/dsh-session-rewind')
  assert.deepEqual(plugin.inject, [
    'slots',
    'locale',
    'sessions',
    'conversation',
    'uiConversation',
    'uiWorkspace',
    'workspaces',
  ])

  const h = makeHarness()
  assert.deepEqual(h.ctx.locale.getNamespace(namespace), labels)
  const expectedSlots = [
    'conversation.chat.user-actions',
    'conversation.input.right',
    'shell.overlay',
  ]
  assert.equal(h.slots.size, expectedSlots.length)
  assert.deepEqual(expectedSlots.filter(name => h.slots.has(name)), expectedSlots)
  assert.ok(!h.slots.has('conversation.chat.user.before'))

  const rowEntry = h.slots.require('conversation.chat.user-actions')
  assert.equal(rowEntry.options.id, namespace)
  assert.equal(rowEntry.options.order, 10)
  assert.equal(rowEntry.options.select, undefined)

  const inputEntry = h.slots.require('conversation.input.right')
  assert.equal(inputEntry.options.id, namespace)
  const withBinding = inputEntry.options.inject('s-1')
  assert.equal(withBinding.sessionInput.tag, 'source-ctx')
  const withoutBinding = inputEntry.options.inject('unknown-session')
  assert.equal(withoutBinding.sessionInput, undefined)

  // Check 8-locale runtime label keys + placeholders.
  assertEightLocaleParity(labels)

  // Check 8 locale/*.json manifest files keep localized branding intact.
  const localeDir = new URL('../locale/', import.meta.url)
  const files = readdirSync(localeDir).sort()
  assert.deepEqual(files, Object.keys(LOCALE_TITLES).map(k => `${k}.json`))
  for (const file of files) {
    const code = file.replace('.json', '')
    const parsed = JSON.parse(readFileSync(new URL(file, localeDir), 'utf8'))
    assert.equal(parsed.meta.title, LOCALE_TITLES[code], `${file} preserves branding`)
  }

  // Verify the built client bundle replaced the old U-turn undo icon with the counter-clockwise circular arrow.
  const builtClient = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(builtClient, /M3\.1 11\.45A6 6 0 1 0 3\.5 4L2\.1 5\.6/)
  assert.doesNotMatch(builtClient, /M9 5 4 10l5 5/)

  h.dispose()
  h.ctx.assertClean()
})

test('content helpers extract multimedia payloads, compute boundaries, and validate host payloads', () => {
  const payload = extractMessagePayload([
    { type: 'text', text: 'hello ' },
    { type: 'image', attachment: { attachmentId: 'img-1', mediaType: 'image/png' } },
    { type: 'file', attachment: { attachmentId: 'file-1', name: 'spec.pdf', bytes: 20 } },
    { type: 'text', text: 'world' },
  ])
  assert.equal(payload.text, 'hello world')
  assert.deepEqual(payload.attachments, [
    { kind: 'image', index: 1, ref: { attachmentId: 'img-1', mediaType: 'image/png' } },
    { kind: 'file', index: 2, ref: { attachmentId: 'file-1', name: 'spec.pdf', bytes: 20 } },
  ])
  assert.equal(fallbackImageName('image/png', 1), 'image-1.png')
  assert.equal(fallbackImageName('image/jpeg', 2), 'image-2.jpg')
  assert.equal(fallbackImageName('application/x-unknown', 3), 'image-3.bin')

  const n1 = userNode({ turn: 1, seq: 3, content: [] })
  const n2 = userNode({ turn: 2, seq: 8, content: [] })
  assert.equal(isUserChatNode(n2), true)
  assert.equal(isUserChatNode({ kind: 'steering', data: { seq: 8, content: [] } }), false)
  assert.equal(turnOf(n2), 2)

  const withId = { ...n2, data: { ...n2.data, messageId: 'msg-2' } }
  const steeringWithId = { ...withId, kind: 'steering', data: { ...withId.data, messageId: 'msg-steer' } }
  const withoutId = { ...n1, data: { ...n1.data } }
  const windowNodes = [withId, steeringWithId, withoutId]
  assert.equal(findUserChatNode(windowNodes, 'msg-2'), withId)
  assert.equal(findUserChatNode(windowNodes, 'msg-2'), withId)
  assert.ok(!findUserChatNode(windowNodes, 'msg-steer'))
  assert.ok(!findUserChatNode(windowNodes, 'missing'))
  assert.deepEqual(clientRewindBoundary({ timeline: { turns: new Map() } }, n1), { kind: 'create' })
  assert.deepEqual(clientRewindBoundary({ timeline: { turns: new Map([[1, { end: { seq: 6 } }]]) } }, n2), {
    kind: 'fork',
    atSeq: 6,
  })
  assert.equal(clientRewindBoundary({ timeline: { turns: new Map() } }, n2), undefined)

  assert.equal(hasNonTurnActivity([{ kind: 'turn' }]), false)
  assert.equal(hasNonTurnActivity([{ kind: 'turn' }, { kind: 'subagent', items: [{ id: 'a' }] }]), true)

  const archiveErr = Object.assign(new Error('active'), {
    name: 'WorkspaceArchiveError',
    rpcError: { code: 'workspace/session-active', details: { activity: [{ kind: 'turn' }] } },
  })
  assert.deepEqual(activeSessionRefusal(archiveErr), [{ kind: 'turn' }])
  assert.equal(activeSessionRefusal(new Error('other')), undefined)

  assert.deepEqual(
    parsePrepareResponse({ boundary: { kind: 'fork', atSeq: 5 }, activity: [] }),
    { boundary: { kind: 'fork', atSeq: 5 }, activity: [] },
  )
  assert.equal(parsePrepareResponse({ boundary: { kind: 'fork', atSeq: -1 }, activity: [] }), undefined)
  assert.equal(parsePrepareResponse({ boundary: { kind: 'create' } }), undefined)
  assert.equal(parsePrepareResponse({ boundary: { kind: 'create' }, activity: [], acpOwned: 'false' }), undefined)

  assert.deepEqual(
    inheritedInboxIds({
      projections: {
        faceOf: () => ({
          getSnapshot: () => ({
            'next-turn': [{ id: 'm1' }, { id: 'm2' }],
            'next-step': [{ id: 'm2' }, { id: 'm3' }, { id: '' }],
          }),
        }),
      },
    }),
    ['m1', 'm2', 'm3'],
  )
})

test('Turn > 1 happy path forks cleanly, restores text+multimedia, clears inbox, preserves pin/position, and switches before archiving', async () => {
  const fileBytes = new TextEncoder().encode('hello attachment')
  const h = makeHarness({
    workspacesState: {
      items: [{ workspaceId: 'ws-1', path: '/repo', sessionIds: ['s-1'] }],
      pinnedSessionIds: ['s-1'],
      archivedSessionIds: [],
    },
    inbox: {
      'next-turn': [{ id: 'queued-1' }],
      'next-step': [{ id: 'queued-2' }],
    },
    async readAttachmentImpl(ref) {
      assert.equal(ref.attachmentId, 'img-1')
      return {
        ok: true,
        value: {
          data: new Uint8Array([1, 2, 3]).buffer,
          attachment: { attachmentId: 'img-1', mediaType: 'image/png', name: undefined },
        },
      }
    },
    async fetchImpl(url) {
      if (url.includes('/api/dsh-session-rewind/prepare')) {
        return Response.json({ boundary: { kind: 'fork', atSeq: 8 }, activity: [] })
      }
      if (url.includes('/api/dsh-session-rewind/file')) {
        assert.match(url, /sessionId=s-1/)
        assert.match(url, /seq=10/)
        assert.match(url, /index=2/)
        assert.match(url, /attachmentId=file-1/)
        return new Response(fileBytes, { status: 200 })
      }
      return new Response('unexpected', { status: 500 })
    },
  })

  const node = userNode({
    turn: 2,
    seq: 10,
    content: [
      { type: 'text', text: 'Rewind me' },
      { type: 'image', attachment: { attachmentId: 'img-1', mediaType: 'image/png' } },
      { type: 'file', attachment: { attachmentId: 'file-1', name: 'notes.txt', bytes: fileBytes.byteLength } },
    ],
  })

  await h.controller.requestRewind('s-1', node)

  const forkCall = h.calls.find(c => c[0] === 'fork')
  assert.deepEqual(forkCall[1], { sessionId: 's-1', atSeq: 8, increaseTitle: false })
  assert.deepEqual(h.removedQueueItems.map(r => r[0]), ['queued-1', 'queued-2'])
  assert.deepEqual(h.draftInitCalls, [{ prompt: 'Rewind me', whenDraftExists: 'replace' }])

  // Ordering invariants: pin before insertSessionBefore, open inside using, open before archive.
  const pinIdx = h.calls.findIndex(c => c[0] === 'pinSession')
  const insertIdx = h.calls.findIndex(c => c[0] === 'insertSessionBefore')
  const openIdx = h.calls.findIndex(c => c[0] === 'openSession')
  const exitIdx = h.calls.findIndex(c => c[0] === 'using.exit')
  const archiveIdx = h.calls.findIndex(c => c[0] === 'archiveSession')
  assert.ok(pinIdx !== -1 && pinIdx < insertIdx, 'pins child before insertSessionBefore')
  assert.ok(openIdx !== -1 && openIdx < exitIdx, 'opens child inside retained using scope')
  assert.ok(openIdx < archiveIdx, 'opens child strictly before archiving source')
  assert.deepEqual(h.calls[openIdx], ['openSession', 's-fork', true])
  assert.deepEqual(h.calls[archiveIdx], ['archiveSession', 's-1', undefined])

  const restored = h.controller.takePendingFiles('s-fork')
  assert.equal(restored.length, 2)
  assert.equal(restored[0].name, 'image-1.png')
  assert.equal(restored[0].type, 'image/png')
  assert.equal(restored[1].name, 'notes.txt')
  assert.equal(restored[1].type, 'application/octet-stream')
  assert.equal(await restored[1].text(), 'hello attachment')

  const snap = h.controller.getSnapshot()
  assert.equal(snap.busySessionId, null)
  assert.deepEqual(snap.toast, {
    seq: 1,
    tone: 'success',
    kind: 'rewound',
    unarchive: { sessionId: 's-1', wasPinned: true },
  })

  const overlayToast = h.renderOverlay()
  assert.equal(overlayToast.props.children[0].type, 'Toast')
  assert.equal(overlayToast.props.children[0].props.actions[0].label, 'Unarchive original')
  assert.equal(overlayToast.props.children[1], false)

  // Unarchive one-click restores pin and reopens original session.
  await h.controller.unarchiveOriginal('s-1', true)
  const unarchiveCall = h.calls.slice(archiveIdx + 1)
  assert.deepEqual(unarchiveCall, [
    ['unarchiveSession', 's-1'],
    ['pinSession', 's-1'],
    ['openSession', 's-1', false],
  ])
  h.dispose()
})

test('Turn 1 attachment-only creates a fresh session with the original preset', async () => {
  const h = makeHarness({
    async readAttachmentImpl(ref) {
      return {
        ok: true,
        value: {
          data: new Uint8Array([9, 8]).buffer,
          attachment: { attachmentId: ref.attachmentId, mediaType: 'image/png', name: 'clip.png' },
        },
      }
    },
    async fetchImpl() {
      return Response.json({ boundary: { kind: 'create' }, activity: [] })
    },
  })

  const node = userNode({
    turn: 1,
    seq: 2,
    content: [{ type: 'image', attachment: { attachmentId: 'img-only', mediaType: 'image/png', name: 'clip.png' } }],
  })
  await h.controller.requestRewind('s-1', node)

  const creates = h.calls.filter(c => c[0] === 'create').map(c => c[1])
  assert.deepEqual(creates, [{ workspaceId: 'ws-1', agentPreset: 'coder' }])
  assert.equal(h.draftInitCalls.length, 0, 'attachment-only skips prompt draft initialization')
  assert.equal(h.controller.peekPendingFiles('s-fresh')[0].name, 'clip.png')
  assert.equal(h.controller.getSnapshot().toast.kind, 'rewound')
  h.dispose()
})

test('a missing or invalid recorded DSH preset never falls through to a different agent', async () => {
  for (const code of ['agent-preset/not-found', 'agent-preset/invalid']) {
    const h = makeHarness({
      async createImpl({ agentPreset }) {
        if (!agentPreset) return 's-wrong-agent'
        throw Object.assign(new Error('missing preset'), { name: 'SessionCreateError', rpcError: { code } })
      },
    })
    await h.controller.requestRewind('s-1', userNode({ turn: 1, seq: 2, content: [{ type: 'text', text: 'private' }] }))
    assert.deepEqual(h.calls, [['create', { workspaceId: 'ws-1', agentPreset: 'coder' }]])
    assert.equal(h.controller.getSnapshot().toast.kind, 'presetUnavailable')
    h.dispose()
  }
})

test('a first ACP turn restores only a draft after reviewing the blank-session selector and permits cancellation', async () => {
  const h = makeHarness({
    async fetchImpl() { return Response.json({ boundary: { kind: 'create' }, activity: [], acpOwned: true }) },
    workspacesState: {
      items: [{ workspaceId: 'ws-1', sessionIds: ['s-1'] }], pinnedSessionIds: ['s-1'], archivedSessionIds: [],
    },
  })
  const node = userNode({ turn: 1, seq: 2, content: [{ type: 'text', text: 'private' }] })
  for (const target of [{ kind: 'native' }, { kind: 'acp', profileId: 'alpha' }, { kind: 'acp', profileId: 'beta' }]) {
    h.ctx.setService('acpActiveSession', { getHeroTarget: () => target })
    await h.controller.requestRewind('s-1', node)
    const modal = h.renderOverlay().props.children[1].props
    assert.equal(modal.title, labels.en.confirmRouteTitle)
    assert.ok(JSON.stringify(modal.children).includes(labels.en.confirmCreateRoute))
    assert.equal(modal.footer.props.children[1].props.children, labels.en.rewind)
    assert.deepEqual(h.calls, [])
    modal.onClose()
    assert.equal(h.controller.getSnapshot().confirm, null)
  }
  await h.controller.requestRewind('s-1', node)
  await Promise.all([h.controller.confirmAndProceed(), h.controller.confirmAndProceed(), h.controller.requestRewind('s-1', node)])
  assert.deepEqual(h.calls.filter(([name]) => name === 'create'), [['create', { workspaceId: 'ws-1' }]])
  assert.deepEqual(h.draftInitCalls, [{ prompt: 'private', whenDraftExists: 'replace' }])
  assert.deepEqual(h.calls.at(-1), ['archiveSession', 's-1', undefined])
  assert.deepEqual(h.controller.getSnapshot().toast.unarchive, { sessionId: 's-1', wasPinned: true })
  h.dispose()
})

test('a DSH takeover outranks ACP history, and a blank session set to ACP still requires review', async () => {
  const h = makeHarness({
    async fetchImpl() { return Response.json({ boundary: { kind: 'create' }, activity: [], acpOwned: false }) },
  })
  const node = userNode({ turn: 1, seq: 2, content: [], source: { kind: 'user', acpProfile: 'alpha' } })
  h.ctx.setService('acpActiveSession', { getHeroTarget: () => ({ kind: 'acp', profileId: 'beta' }) })
  await h.controller.requestRewind('s-1', node)
  assert.equal(h.controller.getSnapshot().confirm?.mode, 'rewind')
  h.controller.cancelConfirm()
  assert.deepEqual(h.calls, [])
  h.ctx.setService('acpActiveSession', { getHeroTarget: () => ({ kind: 'native' }) })
  await h.controller.requestRewind('s-1', node)
  assert.equal(h.controller.getSnapshot().confirm, null)
  assert.deepEqual(h.calls[0], ['create', { workspaceId: 'ws-1', agentPreset: 'coder' }])
  h.dispose()
})

test('an ACP fork reviews DSH resubmission and running work together, without redirecting later native forks', async () => {
  let acpOwned = true
  const h = makeHarness({
    async fetchImpl() { return Response.json({ boundary: { kind: 'fork', atSeq: 5 }, activity: [{ kind: 'turn' }], acpOwned }) },
  })
  h.ctx.setService('acpActiveSession', { getHeroTarget: () => ({ kind: 'acp', profileId: 'beta' }) })
  const node = userNode({ turn: 2, seq: 7, content: [{ type: 'text', text: 'edit' }], source: { kind: 'user', acpProfile: 'alpha' } })
  await h.controller.requestRewind('s-1', node)
  assert.deepEqual(h.calls, [])
  const modal = h.renderOverlay().props.children[1].props
  assert.equal(modal.title, labels.en.confirmTitle)
  assert.ok(JSON.stringify(modal.children).includes(labels.en.confirmForkRoute))
  assert.ok(JSON.stringify(modal.children).includes(labels.en.activityTurn))
  await h.controller.confirmAndProceed()
  assert.deepEqual(h.calls[0], ['fork', { sessionId: 's-1', atSeq: 5, increaseTitle: false }])
  assert.deepEqual(h.draftInitCalls, [{ prompt: 'edit', whenDraftExists: 'replace' }])
  assert.deepEqual(h.calls.at(-1), ['archiveSession', 's-1', { stopActivity: true }])
  await h.controller.unarchiveOriginal('s-1', false)
  acpOwned = false
  await h.controller.requestRewind('s-1', node)
  assert.equal(h.controller.getSnapshot().confirm, null)
  assert.equal(h.calls.filter(([name]) => name === 'fork').length, 2)
  h.dispose()
})

test('offline prepare still warns on ACP history and never grants blanket stop permission for late work', async () => {
  const h = makeHarness({
    async archiveImpl(_id, opts) {
      if (!opts) throw Object.assign(new Error('active job'), {
        name: 'WorkspaceArchiveError',
        rpcError: { code: 'workspace/session-active', details: { activity: [{ kind: 'job' }] } },
      })
    },
  })
  const node = userNode({ turn: 2, seq: 7, content: [], source: { kind: 'user', acpProfile: 'alpha' } })
  await h.controller.requestRewind('s-1', node)
  assert.equal(h.controller.getSnapshot().confirm?.mode, 'rewind')
  assert.deepEqual(h.calls, [])
  await h.controller.confirmAndProceed()
  assert.deepEqual(h.calls.at(-1), ['archiveSession', 's-1', undefined])
  assert.equal(h.controller.getSnapshot().confirm?.mode, 'archive-only')
  const modal = h.renderOverlay().props.children[1].props
  assert.equal(modal.title, labels.en.confirmArchiveTitle)
  assert.equal(modal.description, labels.en.confirmArchiveDesc)
  const pending = h.controller.confirmAndProceed()
  assert.ok(JSON.stringify(h.renderOverlay().props.children[1].props.children).includes(labels.en.confirmArchivePending))
  await pending
  assert.equal(h.calls.filter(([name]) => name === 'fork').length, 1)
  assert.deepEqual(h.calls.at(-1), ['archiveSession', 's-1', { stopActivity: true }])
  h.dispose()
})

test('offline prepare cannot turn an ACP wake or steer into a draft, even through a direct controller call', async () => {
  const h = makeHarness({ fetchImpl: async () => { throw new Error('offline') } })
  for (const extra of [{ acpWake: { source: 'bot', summary: 'Ready' } }, { acpSteer: true }]) {
    await h.controller.requestRewind('s-1', userNode({
      turn: 1, seq: 2, content: [{ type: 'text', text: 'private' }], source: { kind: 'user', acpProfile: 'alpha', ...extra },
    }))
    assert.equal(h.controller.getSnapshot().confirm, null)
    assert.deepEqual(h.calls, [])
  }
  h.dispose()
})

test('a temporary blank row must settle before restoring a fork draft that Hero could intercept', async () => {
  for (const settled of [true, false]) {
    const h = makeHarness({
      forkBlank: true,
      async refreshImpl(rows) { if (settled) rows['s-fork'].blank = false },
    })
    h.ctx.setService('acpActiveSession', { getHeroTarget: () => ({ kind: 'acp', profileId: 'beta' }) })
    await h.controller.requestRewind('s-1', userNode({
      turn: 2, seq: 7, content: [{ type: 'text', text: 'edit' }], source: { kind: 'user', acpProfile: 'alpha' },
    }))
    await h.controller.confirmAndProceed()
    const names = h.calls.map(([name]) => name)
    assert.deepEqual(names.slice(0, 3), ['fork', 'using.enter', 'refresh'])
    assert.equal(names.includes('draftInit'), settled)
    assert.equal(names.includes('openSession'), settled)
    assert.equal(names.includes('archiveSession'), settled)
    assert.equal(h.controller.getSnapshot().toast?.kind, settled ? 'rewound' : 'childNotReady')
    assert.equal(h.controller.getSnapshot().confirm, null)
    h.dispose()
  }
})

test('a completed but unsuccessful history open never restores a draft or archives the source', async () => {
  const h = makeHarness({ childOpenState: 'error', inbox: { 'next-turn': [{ id: 'pending' }] } })
  await h.controller.requestRewind('s-1', userNode({ turn: 2, seq: 7, content: [{ type: 'text', text: 'edit' }] }))
  assert.deepEqual(h.calls.map(([name]) => name), ['fork', 'using.enter', 'using.exit'])
  assert.equal(h.controller.getSnapshot().toast?.kind, 'childNotReady')
  h.dispose()
})

test('failure to remove inherited pending prompts stops before opening or archiving', async () => {
  const h = makeHarness({
    inbox: { 'next-turn': [{ id: 'pending' }] },
    removeQueueImpl: async () => ({ ok: false, error: { code: 'session/writer-held', message: 'writer held' } }),
  })
  await h.controller.requestRewind('s-1', userNode({ turn: 2, seq: 7, content: [{ type: 'text', text: 'edit' }] }))
  assert.deepEqual(h.removedQueueItems, [['pending', { kind: 'remove' }]])
  assert.equal(h.calls.some(([name]) => ['draftInit', 'openSession', 'archiveSession'].includes(name)), false)
  assert.equal(h.controller.getSnapshot().toast?.kind, 'childNotReady')
  assert.equal(h.renderOverlay().props.children[0].props.text, labels.en.childNotReady)
  h.dispose()
})

test('running turn only rewinds immediately with stopActivity, while non-turn activity confirms before forking', async () => {
  // Turn-only active: no confirmation modal, passes stopActivity: true.
  const turnOnly = makeHarness({
    async fetchImpl() {
      return Response.json({ boundary: { kind: 'fork', atSeq: 5 }, activity: [{ kind: 'turn' }] })
    },
  })
  await turnOnly.controller.requestRewind('s-1', userNode({ turn: 2, seq: 7, content: [{ type: 'text', text: 'hi' }] }))
  assert.equal(turnOnly.controller.getSnapshot().confirm, null)
  assert.deepEqual(turnOnly.calls.find(c => c[0] === 'archiveSession'), ['archiveSession', 's-1', { stopActivity: true }])
  turnOnly.dispose()

  // Non-turn active: pauses before fork; cancel leaves zero forks; confirm executes with stopActivity.
  const withSubagent = makeHarness({
    async fetchImpl() {
      return Response.json({
        boundary: { kind: 'fork', atSeq: 5 },
        activity: [{ kind: 'subagent', items: [{ id: 'sub-1', label: 'Researcher' }] }],
      })
    },
  })
  await withSubagent.controller.requestRewind('s-1', userNode({ turn: 2, seq: 7, content: [{ type: 'text', text: 'wait' }] }))
  assert.equal(withSubagent.calls.some(c => c[0] === 'fork'), false, 'no fork while awaiting confirmation')
  const confirmSnap = withSubagent.controller.getSnapshot().confirm
  assert.equal(confirmSnap.mode, 'rewind')
  assert.equal(confirmSnap.displayTitle, 'Original Chat')

  const overlayBefore = withSubagent.renderOverlay()
  assert.equal(overlayBefore.props.children[0], false)
  assert.equal(overlayBefore.props.children[1].type, 'Modal')
  assert.equal(overlayBefore.props.children[1].props.tone, 'warning')

  withSubagent.controller.cancelConfirm()
  assert.equal(withSubagent.controller.getSnapshot().confirm, null)
  assert.equal(withSubagent.calls.some(c => c[0] === 'fork'), false)

  await withSubagent.controller.requestRewind('s-1', userNode({ turn: 2, seq: 7, content: [{ type: 'text', text: 'go' }] }))
  await withSubagent.controller.confirmAndProceed()
  assert.equal(withSubagent.controller.getSnapshot().confirm, null)
  assert.equal(withSubagent.calls.some(c => c[0] === 'fork'), true)
  assert.deepEqual(withSubagent.calls.find(c => c[0] === 'archiveSession'), ['archiveSession', 's-1', { stopActivity: true }])
  withSubagent.dispose()
})

test('host unavailable falls back to loadOlder + client boundary and handles archive refusal fallback', async () => {
  let archiveCalls = 0
  const h = makeHarness({
    turns: new Map(),
    olderPages: [new Map([[1, { end: { seq: 5 } }]])],
    async fetchImpl() {
      return new Response('nope', { status: 404 })
    },
    async archiveImpl(_id, opts) {
      archiveCalls += 1
      if (archiveCalls === 1 && opts === undefined) {
        throw Object.assign(new Error('active subagent'), {
          name: 'WorkspaceArchiveError',
          rpcError: {
            code: 'workspace/session-active',
            details: { activity: [{ kind: 'job', items: [{ id: 'j-1', label: 'Build' }] }] },
          },
        })
      }
    },
  })

  await h.controller.requestRewind('s-1', userNode({ turn: 2, seq: 7, content: [{ type: 'text', text: 'fallback' }] }))
  assert.equal(h.calls.some(c => c[0] === 'loadOlder'), true)
  assert.equal(h.calls.some(c => c[0] === 'fork' && c[1].atSeq === 5), true)
  assert.equal(h.controller.getSnapshot().confirm.mode, 'archive-only')

  await h.controller.confirmAndProceed()
  assert.equal(h.controller.getSnapshot().confirm, null)
  assert.equal(h.controller.getSnapshot().toast.kind, 'rewound')
  h.dispose()
})

test('an attachment-only fork keeps readable files and warns about missing ones', async () => {
  const partial = makeHarness({
    async readAttachmentImpl(ref) {
      if (ref.attachmentId === 'img-ok') {
        return {
          ok: true,
          value: {
            data: new Uint8Array([1]).buffer,
            attachment: { attachmentId: 'img-ok', mediaType: 'image/png', name: 'ok.png' },
          },
        }
      }
      return { ok: false }
    },
    async fetchImpl(url) {
      if (url.includes('/prepare')) return Response.json({ boundary: { kind: 'fork', atSeq: 5 }, activity: [] })
      return new Response('missing', { status: 404 })
    },
  })
  await partial.controller.requestRewind('s-1', userNode({
    turn: 2,
    seq: 7,
    content: [
      { type: 'image', attachment: { attachmentId: 'img-ok', mediaType: 'image/png' } },
      { type: 'file', attachment: { attachmentId: 'file-missing', name: 'lost.bin', bytes: 5 } },
    ],
  }))
  assert.equal(partial.controller.getSnapshot().toast.kind, 'rewoundPartialAttachments')
  assert.equal(partial.controller.getSnapshot().toast.count, 1)
  assert.equal(partial.controller.getSnapshot().toast.tone, 'warning')
  assert.deepEqual(partial.controller.takePendingFiles('s-fork').map(file => file.name), ['ok.png'])
  assert.deepEqual(partial.calls.at(-1), ['archiveSession', 's-1', undefined])
  partial.dispose()
})

test('text still becomes a draft when all attachments fail', async () => {
  const h = makeHarness()
  await h.controller.requestRewind('s-1', userNode({
    turn: 1,
    seq: 2,
    content: [
      { type: 'text', text: 'keep this' },
      { type: 'image', attachment: { attachmentId: 'img-bad', mediaType: 'image/png' } },
    ],
  }))
  assert.deepEqual(h.draftInitCalls, [{ prompt: 'keep this', whenDraftExists: 'replace' }])
  assert.equal(h.controller.getSnapshot().toast.kind, 'rewoundNoAttachments')
  assert.deepEqual(h.calls.at(-1), ['archiveSession', 's-1', undefined])
  h.dispose()
})

test('an unreadable attachment-only first turn leaves the running turn untouched and allows retry', async () => {
  let readable = false
  const h = makeHarness({
    async fetchImpl() { return Response.json({ boundary: { kind: 'create' }, activity: [{ kind: 'turn' }] }) },
    async readAttachmentImpl(attachment) {
      if (!readable) return { ok: false }
      return { ok: true, value: { attachment, data: new Uint8Array([1]).buffer } }
    },
  })
  const node = userNode({
    turn: 1,
    seq: 2,
    content: [{ type: 'image', attachment: { attachmentId: 'img', mediaType: 'image/png', name: 'clip.png' } }],
  })
  await h.controller.requestRewind('s-1', node)
  assert.deepEqual(h.calls, [])
  const { busySessionId, confirm, toast } = h.controller.getSnapshot()
  assert.equal(busySessionId, null)
  assert.equal(confirm, null)
  assert.equal(toast.tone, 'warning')
  assert.equal(toast.unarchive, undefined)
  assert.equal(h.renderOverlay().props.children[0].props.text, labels.en.attachmentsUnavailable)

  readable = true
  await h.controller.requestRewind('s-1', node)
  assert.equal(h.controller.takePendingFiles('s-fresh')[0].name, 'clip.png')
  assert.equal(h.controller.getSnapshot().toast.kind, 'rewound')
  h.dispose()
})

test('an unreadable attachment-only fork can be retried in the dialog without stopping work', async () => {
  let readable = false
  const h = makeHarness({
    async fetchImpl(url) {
      if (url.includes('/prepare')) return Response.json({ boundary: { kind: 'fork', atSeq: 5 }, activity: [{ kind: 'job' }] })
      return readable ? new Response('hello') : new Response(null, { status: 404 })
    },
  })
  await h.controller.requestRewind('s-1', userNode({
    turn: 2,
    seq: 7,
    content: [
      { type: 'text', text: '  ' },
      { type: 'file', attachment: { attachmentId: 'file', name: 'notes.txt', bytes: 5 } },
    ],
  }))
  await h.controller.confirmAndProceed()
  assert.deepEqual(h.calls, [])
  const modal = h.renderOverlay().props.children[1].props
  assert.equal(modal.children.find(child => child?.props?.role === 'alert').props.children, labels.en.attachmentsUnavailable)
  assert.equal(modal.footer.props.children[1].props.disabled, false)

  readable = true
  const retry = h.controller.confirmAndProceed()
  assert.equal(h.controller.getSnapshot().confirm.error, undefined)
  await retry
  assert.equal(h.controller.getSnapshot().confirm, null)
  assert.equal(await h.controller.takePendingFiles('s-fork')[0].text(), 'hello')
  assert.deepEqual(h.calls.at(-1), ['archiveSession', 's-1', { stopActivity: true }])
  h.dispose()
})

test('handles fork/archive failures, unarchive failures, and busy re-entrancy safely', async () => {
  // Fork failure must not switch or archive, and unarchive failure shows warning toast.
  let releaseFork
  const forkGate = new Promise(resolve => { releaseFork = resolve })
  const errors = makeHarness({
    async fetchImpl() { return Response.json({ boundary: { kind: 'fork', atSeq: 5 }, activity: [] }) },
    async forkImpl() {
      await forkGate
      throw new Error('fork exploded')
    },
    async unarchiveImpl() { throw new Error('unarchive denied') },
  })
  const firstRun = errors.controller.requestRewind('s-1', userNode({ turn: 2, seq: 7, content: [{ type: 'text', text: 'x' }] }))
  const concurrentRun = errors.controller.requestRewind('s-1', userNode({ turn: 2, seq: 7, content: [{ type: 'text', text: 'y' }] }))
  releaseFork()
  await Promise.all([firstRun, concurrentRun])
  assert.equal(errors.calls.filter(c => c[0] === 'fork').length, 1, 'ignores concurrent request while busy')
  assert.equal(errors.calls.some(c => c[0] === 'openSession'), false)
  assert.equal(errors.calls.some(c => c[0] === 'archiveSession'), false)
  assert.equal(errors.controller.getSnapshot().toast.kind, 'rewindFailed')

  await errors.controller.unarchiveOriginal('s-1', false)
  assert.equal(errors.controller.getSnapshot().toast.kind, 'unarchiveFailed')
  errors.dispose()

  // Archive failure after switch reports archiveFailed while keeping child open.
  const archiveErrHarness = makeHarness({
    async fetchImpl() { return Response.json({ boundary: { kind: 'fork', atSeq: 5 }, activity: [] }) },
    async archiveImpl() { throw new Error('disk full') },
  })
  await archiveErrHarness.controller.requestRewind('s-1', userNode({ turn: 2, seq: 7, content: [{ type: 'text', text: 'z' }] }))
  assert.equal(archiveErrHarness.calls.some(c => c[0] === 'openSession'), true)
  assert.equal(archiveErrHarness.controller.getSnapshot().toast.kind, 'archiveFailed')
  archiveErrHarness.dispose()
})

test('expires stale pendingFiles after pendingFilesTtlMs when composer never mounts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const bytes = new Uint8Array([1, 2, 3]).buffer
  const ttlHarness = makeHarness({
    createImpl: async () => 's-ttl',
    async fetchImpl() { return Response.json({ boundary: { kind: 'create' }, activity: [] }) },
    async readAttachmentImpl(ref) {
      return {
        ok: true,
        value: { data: bytes, attachment: { attachmentId: ref.attachmentId, mediaType: 'image/png', name: 'ttl.png' } },
      }
    },
  })
  await ttlHarness.controller.requestRewind('s-1', userNode({
    turn: 1,
    seq: 2,
    content: [{ type: 'image', attachment: { attachmentId: 'img-ttl', mediaType: 'image/png' } }],
  }))
  assert.equal(ttlHarness.controller.peekPendingFiles('s-ttl')?.length, 1)
  t.mock.timers.tick(60_000)
  assert.equal(ttlHarness.controller.peekPendingFiles('s-ttl'), undefined)
  ttlHarness.dispose()
})

test('MessageRewind gates eligibility and permissions on user-actions and guards archived or deleting sessions', async () => {
  const h = makeHarness()
  const makeProps = ({
    node,
    messageId = 'msg-1',
    subagent = null,
    archivedSessionIds = [],
    deletingSessionIds = [],
    items = [{ workspaceId: 'ws-1', path: '/repo', sessionIds: ['s-1'] }],
    access = {},
    workspaceAccess = true,
  }) => {
    const nodes = node === undefined ? [] : [node]
    return {
      sessionId: 's-1',
      messageId,
      useSession: selector => selector({ subagent }),
      useChat: selector => selector({ nodes: { values: () => nodes } }),
      useWorkspaces: selector => selector({
        items,
        pinnedSessionIds: [],
        archivedSessionIds,
        deletingSessionIds,
        capabilities: { sessionDelete: false },
      }),
      useAccess: endpoint => access[endpoint] ?? true,
      useWorkspaceAccess: () => workspaceAccess,
    }
  }
  const seatOf = rendered => {
    const children = Array.isArray(rendered?.props?.children) ? rendered.props.children : []
    return children.find(child => child && typeof child === 'object' && child.type !== 'span')
  }

  const turn1 = { ...userNode({ turn: 1, seq: 2, content: [] }), data: { seq: 2, content: [], source: { kind: 'user' }, messageId: 'msg-1' } }
  const turn2 = { ...userNode({ turn: 2, seq: 8, content: [] }), data: { seq: 8, content: [], source: { kind: 'user' }, messageId: 'msg-2' } }
  const acpWake = { ...turn1, data: { ...turn1.data, source: { kind: 'user', acpWake: { source: 'alarm', summary: 'Check' } } } }
  const acpSteer = { ...turn1, data: { ...turn1.data, source: { kind: 'user', acpSteer: true } } }

  // Eligible Turn 1 with workspace access checks workspace session/create.
  const wsAllowed = seatOf(h.renderRow(makeProps({ node: turn1, workspaceAccess: true })))
  assert.ok(wsAllowed)
  assert.ok(wsAllowed.type(wsAllowed.props))
  const wsDenied = seatOf(h.renderRow(makeProps({ node: turn1, workspaceAccess: false })))
  assert.ok(wsDenied)
  assert.ok(!wsDenied.type(wsDenied.props))

  // Eligible Turn 1 ungrouped requires global session/create.
  assert.ok(seatOf(h.renderRow(makeProps({ node: turn1, items: [], access: { 'session/create': true } }))))
  assert.ok(!seatOf(h.renderRow(makeProps({ node: turn1, items: [], access: { 'session/create': false } }))))

  // Eligible Turn > 1 requires session/fork.
  assert.ok(seatOf(h.renderRow(makeProps({ node: turn2, messageId: 'msg-2', access: { 'session/fork': true } }))))
  assert.ok(!seatOf(h.renderRow(makeProps({ node: turn2, messageId: 'msg-2', access: { 'session/fork': false } }))))

  // Rejected counterparts return null.
  assert.ok(!h.renderRow(makeProps({ node: acpWake })))
  assert.ok(!h.renderRow(makeProps({ node: acpSteer })))
  assert.ok(!h.renderRow(makeProps({ node: turn1, subagent: { address: { mode: 'continuable' } } })))
  assert.ok(!h.renderRow(makeProps({ node: turn1, archivedSessionIds: ['s-1'] })))
  assert.ok(!h.renderRow(makeProps({ node: turn1, deletingSessionIds: ['s-1'] })))
  assert.ok(!h.renderRow(makeProps({ node: turn1, access: { 'workspace/archiveSession': false } })))
  h.dispose()

  // Controller aborts before create/fork when session becomes archived or deleting while awaiting confirmation.
  for (const state of [
    { archivedSessionIds: ['s-1'], deletingSessionIds: [] },
    { archivedSessionIds: [], deletingSessionIds: ['s-1'] },
  ]) {
    const workspacesState = {
      items: [{ workspaceId: 'ws-1', path: '/repo', sessionIds: ['s-1'] }],
      pinnedSessionIds: [],
      archivedSessionIds: [],
      deletingSessionIds: [],
      capabilities: { sessionDelete: true },
    }
    const guardHarness = makeHarness({
      workspacesState,
      async fetchImpl() {
        return Response.json({ boundary: { kind: 'fork', atSeq: 5 }, activity: [], acpOwned: true })
      },
    })
    await guardHarness.controller.requestRewind('s-1', userNode({ turn: 2, seq: 8, content: [{ type: 'text', text: 'edit' }] }))
    assert.equal(guardHarness.controller.getSnapshot().confirm?.mode, 'rewind')
    workspacesState.archivedSessionIds = state.archivedSessionIds
    workspacesState.deletingSessionIds = state.deletingSessionIds
    await guardHarness.controller.confirmAndProceed()
    assert.equal(guardHarness.calls.length, 0)
    assert.equal(guardHarness.controller.getSnapshot().confirm?.error, 'Session unavailable')
    guardHarness.dispose()
  }
})
