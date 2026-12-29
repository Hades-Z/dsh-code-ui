import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
// 运行发布文件里的菜单和插入函数，用可记录调用的输入框替代宿主。
function setup() {
  const calls = [], notices = [], refs = []
  const snapshot = { draft: '已有正文', draftRev: 1, phase: 'plain', occurrences: [] }
  const shell = {
    snapshot,
    insertText(text, span) { calls.push({ text, ...span }); return true },
    insertReference(chip, span) { calls.push({ chip, ...span }); return true },
  }
  const store = { inputSessionId: 's1', references: [], activePath: '/项目/a.md' }
  const env = {
    store, ctx: { get: () => ({ input: { shell: () => shell } }) },
    emit() {}, closeMenu() {}, showToast: msg => notices.push(msg),
    chipLabelFor: r => r.path, baseName: p => p.split('/').pop(), langOf: () => 'md',
    async callHost(method, args) {
      assert.equal(method, 'add-reference')
      refs.push(args)
      return { reference: { ...args, id: String(refs.length) } }
    },
  }
  for (const name of ['openNodeMenu','onEditorContext','citeWholeFile','doCite','insertRefChipDirect','draftEnd','citeFolder']) {
    const start = source.search(new RegExp('^    (?:async )?function ' + name + '[(]', 'm'))
    if (start >= 0) runInNewContext(source.slice(start, source.indexOf('\n    }', start) + 6), env)
  }
  const ev = { preventDefault() {}, stopPropagation() {} }
  function menu(path, isDir = true) {
    env.openNodeMenu(ev, { path, isDir })
    return store.ctxMenu.items
  }
  const folder = path => menu(path).find(x => x.label === '引用给 AI（文件夹）')
  return { calls, refs, notices, shell, snapshot, store, menu, folder, env, ev }
}

test('文件夹路径追加到现有引用之后，不读取目录', () => {
  const { folder, snapshot, calls, refs } = setup()
  snapshot.draft = '已有正文@abc'
  snapshot.occurrences = [{ length: 4 }]
  folder('/项目/资料').act()
  assert.deepEqual(calls[0], { text: ' @/项目/资料/ ', start: 5, end: 5, draftRev: 1 })
  snapshot.draft = ''
  snapshot.occurrences = []
  folder('/my docs/').act()
  folder('C:\\src').act()
  assert.equal(calls[1].text, '@"/my docs/" ')
  assert.equal(calls[2].text, '@C:\\src\\ ')
  assert.equal(refs.length, 0)
})

test('整文件与第 139–141 行选区均写入输入框', async () => {
  const { env, ev, store, menu, calls, refs } = setup()
  const items = menu(store.activePath, false)
  assert.ok(!items.some(x => x.label.includes('引用给 AI（文件夹）')))
  await items.find(x => x.label.includes('整个文件')).act()
  assert.equal(JSON.parse(calls[0].chip.ref).lineStart, null)
  const prefix = 'x\n'.repeat(138), part = '首行\n中间\n末行'
  env.onEditorContext({ ...ev, target: { value: prefix + part + '\n外部', selectionStart: prefix.length, selectionEnd: prefix.length + part.length } })
  store.ctxMenu.items.find(x => x.label === '引用（给 AI）').act()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(refs[1].text, part)
  const r = JSON.parse(calls[1].chip.ref)
  assert.deepEqual([r.path, r.lineStart, r.lineEnd], [store.activePath, 139, 141])
})

test('会话已切换、路径含换行或草稿锁定时不写入，插入被拒绝时提示', () => {
  const { folder, store, calls, snapshot, shell, notices } = setup()
  const item = folder('/a')
  store.inputSessionId = 's2'
  item.act()
  folder('/a\nb').act()
  snapshot.phase = 'busy'
  folder('/a').act()
  assert.equal(calls.length, 0)
  snapshot.phase = 'plain'
  shell.insertText = () => false
  folder('/a').act()
  assert.match(notices.at(-1), /未插入/)
})

test('空白会话通过输入区绑定当前会话，切换后不沿用旧菜单', () => {
  assert.match(source, /name: 'conversation.input.dock', id: 'cdex-input-bridge'/)
  const { env, store, folder, calls } = setup()
  delete store.inputSessionId
  env.React = { useEffect: fn => fn() }
  env.handleSessionSwitch = sid => { store.sessionId = sid }
  env.ensureShellSubmitPatch = () => {}
  const start = source.indexOf('    function InputBridge(')
  runInNewContext(source.slice(start, source.indexOf('\n    }', start) + 6), env)
  env.InputBridge({ sessionId: 'blank' })
  const item = folder('/项目')
  item.act()
  assert.equal(calls.length, 1)
  env.InputBridge({ sessionId: 'next' })
  item.act()
  assert.equal(calls.length, 1)
})
