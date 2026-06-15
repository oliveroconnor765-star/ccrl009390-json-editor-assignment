/* global fdescribe beforeEach afterEach it expect */
import { JSONEditor } from '../../src/core'

fdescribe('DIAG legacy deps isolated v2', () => {
  let element, editor
  beforeEach(() => {
    document.body.insertAdjacentHTML('afterbegin', '<div id="fixture"></div>')
    element = document.getElementById('fixture')
  })
  afterEach(() => {
    if (editor) editor.destroy()
    editor = null
    const f = document.getElementById('fixture')
    if (f) f.remove()
  })

  const build = async (schema, options = {}) => {
    const ed = new JSONEditor(element, { schema, ...options })
    await ed.load()
    return ed
  }
  const settle = (ed) => new Promise(resolve => {
    const h = () => { ed.off('change', h); resolve() }
    ed.on('change', h)
  })
  const schema = {
    type: 'object',
    required: ['gender'],
    properties: {
      gender: { type: 'string', enum: ['female', 'male', 'other'] },
      maleSpecific: { type: 'string', options: { dependencies: { gender: 'male' } } },
      femaleSpecific: { type: 'string', options: { dependencies: { gender: 'female' } } },
      nickname: { type: 'string' }
    },
    if: { properties: { gender: { const: 'other' } } },
    then: { properties: { nickname: { minLength: 3 } } }
  }

  it('coexistence settle-per-change', async () => {
    editor = await build(schema, { show_errors: 'always' })
    await settle(editor)
    editor.getEditor('root.gender').setValue('other')
    await settle(editor)
    editor.getEditor('root.nickname').setValue('ab')
    await settle(editor)
    console.log('DIAG2 other/ab results=' + JSON.stringify((editor.validation_results || []).map(x => x.message)) + ' value=' + JSON.stringify(editor.getValue()))
    expect(editor.validation_results.length).toBeGreaterThan(0)
    editor.getEditor('root.nickname').setValue('abcd')
    await settle(editor)
    console.log('DIAG2 other/abcd results=' + JSON.stringify((editor.validation_results || []).map(x => x.message)) + ' value=' + JSON.stringify(editor.getValue()))
    expect(editor.validation_results.length).toBe(0)
  })
})
