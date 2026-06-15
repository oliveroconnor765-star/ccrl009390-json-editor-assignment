/* global describe beforeEach afterEach it expect */

import { JSONEditor } from '../../src/core'

/*
 * Focused coverage for conditional JSON Schema behaviour:
 *   - dependentRequired
 *   - dependentSchemas
 *   - if / then / else branch switching
 *   - legacy editor options.dependencies
 *   - rendering / getValue() consistency after repeated user-like changes
 *
 * These exercise the real editor + validator pipeline (the same path the UI
 * uses) rather than snapshots, and verify that validation messages, active
 * optional fields and stored values stay correct when controlling fields are
 * toggled back and forth.
 */
describe('Conditional schema behaviour', () => {
  let element
  let editor

  beforeEach(() => {
    document.body.insertAdjacentHTML('afterbegin', '<div id="fixture"></div>')
    element = document.getElementById('fixture')
  })

  afterEach(() => {
    if (editor) editor.destroy()
    editor = null
    const fixture = document.getElementById('fixture')
    if (fixture) fixture.remove()
  })

  /* Build an editor and resolve once it is ready. */
  const build = async (schema, options = {}) => {
    const ed = new JSONEditor(element, { schema, ...options })
    await ed.load()
    return ed
  }

  /*
   * Resolve once the editor has fully quiesced.
   *
   * onChange validates/renders inside a requestAnimationFrame, and conditional
   * behaviour (legacy `options.dependencies` visibility plus if/then/else
   * reconfiguration) can chain several such cycles after a single user action.
   * Waiting for one "change" event is therefore racy. Instead we poll across
   * animation frames until both the stored value and the rendered validation
   * results stop changing, which is a deterministic signal that every queued
   * cycle has run. A frame cap guards against an unexpected hang.
   */
  const settle = (ed) => new Promise(resolve => {
    let last
    let stableFrames = 0
    let guard = 0
    const snapshot = () => JSON.stringify(ed.getValue()) + '|' + JSON.stringify(messagesOf(ed))
    const tick = () => {
      const snap = snapshot()
      if (snap === last) stableFrames++
      else { stableFrames = 0; last = snap }
      if (stableFrames >= 2 || guard++ > 60) resolve()
      else window.requestAnimationFrame(tick)
    }
    window.requestAnimationFrame(tick)
  })

  const messagesOf = (ed) => (ed.validation_results || []).map(e => e.message)
  const hasMessageContaining = (ed, substring) => messagesOf(ed).some(m => m.includes(substring))

  /* What validation currently renders should always match the current value. */
  const renderedMatchesValue = (ed) => {
    const rendered = messagesOf(ed).slice().sort()
    const fresh = ed.validate(ed.getValue()).map(e => e.message).sort()
    return JSON.stringify(rendered) === JSON.stringify(fresh)
  }

  describe('dependentRequired', () => {
    const schema = {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string' },
        credit_card: { type: 'number' },
        billing_address: { type: 'string' },
        delivery: { type: 'string' },
        delivery_address: { type: 'string' }
      },
      dependentRequired: {
        credit_card: ['billing_address'],
        delivery: ['delivery_address']
      }
    }

    it('reports the missing dependent only when the trigger is present and clears it once supplied', async () => {
      editor = await build(schema, { show_opt_in: true })

      /* No trigger -> dependentRequired must stay silent. */
      expect(editor.validate({ name: 'a' }).some(e => e.message.includes('billing_address'))).toBe(false)

      /* Trigger present, dependent missing -> error names the dependent. */
      const triggered = editor.validate({ name: 'a', credit_card: 1234 })
      expect(triggered.some(e => e.message.includes('billing_address'))).toBe(true)

      /* Dependent supplied -> error cleared. */
      const satisfied = editor.validate({ name: 'a', credit_card: 1234, billing_address: '1 Main St' })
      expect(satisfied.some(e => e.message.includes('billing_address'))).toBe(false)
    })

    it('reports every missing dependent when several triggers are active at once', async () => {
      editor = await build(schema, { show_opt_in: true })

      /* Both credit_card and delivery are present but both of their dependents
       * are missing. Every missing dependent must be reported - an earlier
       * trigger must not be overwritten by a later one. */
      const errors = editor.validate({ name: 'a', credit_card: 1234, delivery: 'express' })
      const combined = errors.map(e => e.message).join(' | ')

      expect(combined).toContain('billing_address')
      expect(combined).toContain('delivery_address')
    })

    it('activates the dependent optional field as soon as the trigger field is set', async () => {
      editor = await build(schema, { show_opt_in: true })
      await settle(editor)

      /* Deterministic starting point: nothing optional active. */
      editor.setValue({ name: 'a' })
      await settle(editor)
      expect(editor.getEditor('root.credit_card').isActive()).toBe(false)
      expect(editor.getEditor('root.billing_address').isActive()).toBe(false)

      /* Setting the trigger must activate it and auto-activate its dependent. */
      editor.setValue({ name: 'a', credit_card: 1234 })
      await settle(editor)
      expect(editor.getEditor('root.credit_card').isActive()).toBe(true)
      expect(editor.getEditor('root.billing_address').isActive()).toBe(true)

      /* The now-active dependent is part of the stored value. */
      expect(Object.prototype.hasOwnProperty.call(editor.getValue(), 'billing_address')).toBe(true)
    })
  })

  describe('dependentSchemas', () => {
    const schema = {
      type: 'object',
      properties: {
        credit_card: { type: 'number' },
        billing_address: { type: 'string' }
      },
      dependentSchemas: {
        credit_card: {
          properties: { billing_address: { type: 'string' } },
          required: ['billing_address']
        }
      }
    }

    it('reports the nested required field only while the trigger is present', async () => {
      editor = await build(schema, { show_opt_in: true })

      expect(editor.validate({}).length).toBe(0)
      expect(editor.validate({ credit_card: 1 }).some(e => e.message.includes("missing the required property 'billing_address'"))).toBe(true)
      expect(editor.validate({ credit_card: 1, billing_address: '1 Main St' }).length).toBe(0)
      /* Trigger removed -> the dependent schema does not apply. */
      expect(editor.validate({ billing_address: '1 Main St' }).length).toBe(0)
    })

    it('does not leave a stale rendered error after the trigger is removed', async () => {
      editor = await build(schema, { show_opt_in: true, show_errors: 'always' })
      await settle(editor)

      editor.setValue({ credit_card: 1234 })
      await settle(editor)
      expect(hasMessageContaining(editor, "missing the required property 'billing_address'")).toBe(true)
      if (editor.root.error_holder) {
        expect(editor.root.error_holder.style.display).not.toBe('none')
      }

      /* Remove the trigger -> the error must not linger. */
      editor.setValue({})
      await settle(editor)
      expect(hasMessageContaining(editor, "missing the required property 'billing_address'")).toBe(false)
      if (editor.root.error_holder) {
        expect(editor.root.error_holder.style.display).toBe('none')
      }
    })
  })

  describe('if / then / else', () => {
    const schema = {
      type: 'object',
      properties: {
        country: { type: 'string', enum: ['America', 'Canada'], default: 'America' },
        postal_code: { type: 'string' }
      },
      if: { properties: { country: { const: 'America' } } },
      then: { properties: { postal_code: { pattern: '^[0-9]{5}(-[0-9]{4})?$' } } },
      else: { properties: { postal_code: { pattern: '^[A-Z][0-9][A-Z] [0-9][A-Z][0-9]$' } } }
    }

    it('validates against the branch selected by the discriminator', async () => {
      editor = await build(schema)

      expect(editor.validate({ country: 'America', postal_code: '20500' }).length).toBe(0)
      expect(editor.validate({ country: 'America', postal_code: 'A1B 2C3' }).length).toBeGreaterThan(0)
      expect(editor.validate({ country: 'Canada', postal_code: 'A1B 2C3' }).length).toBe(0)
      expect(editor.validate({ country: 'Canada', postal_code: '20500' }).length).toBeGreaterThan(0)
    })

    it('revalidates an already-edited field when the discriminator changes branch', async () => {
      editor = await build(schema, { show_errors: 'always' })
      await settle(editor)

      /* Edit postal_code so it is valid under the then branch. */
      editor.setValue({ country: 'America', postal_code: '20500' })
      await settle(editor)
      expect(editor.validation_results.length).toBe(0)

      /* Switch the discriminator: the previously valid value now violates
       * the else branch and must be reported. */
      editor.getEditor('root.country').setValue('Canada')
      await settle(editor)
      expect(editor.validation_results.length).toBeGreaterThan(0)
      expect(hasMessageContaining(editor, 'pattern')).toBe(true)

      /* Switching back clears the error again. */
      editor.getEditor('root.country').setValue('America')
      await settle(editor)
      expect(editor.validation_results.length).toBe(0)
    })
  })

  describe('legacy options.dependencies', () => {
    const schema = {
      type: 'object',
      required: ['gender'],
      properties: {
        gender: { type: 'string', enum: ['female', 'male', 'other'] },
        maleSpecific: {
          type: 'string',
          options: { dependencies: { gender: 'male' } }
        },
        femaleSpecific: {
          type: 'string',
          options: { dependencies: { gender: 'female' } }
        },
        /* Always-visible field driven by a JSON Schema conditional, used to
         * prove the conditional validation path still runs alongside the
         * legacy visibility mechanism. */
        nickname: { type: 'string' }
      },
      if: { properties: { gender: { const: 'other' } } },
      then: { properties: { nickname: { minLength: 3 } } }
    }

    const isVisible = (ed, path) => {
      const ce = ed.getEditor(path)
      const wrapper = ce.container || ce.control
      return ce.dependenciesFulfilled && wrapper.style.display !== 'none'
    }

    it('hides and shows dependent editors as the controlling field toggles back and forth', async () => {
      editor = await build(schema, { show_errors: 'always' })
      await settle(editor)

      editor.getEditor('root.gender').setValue('male')
      await settle(editor)
      expect(isVisible(editor, 'root.maleSpecific')).toBe(true)
      expect(isVisible(editor, 'root.femaleSpecific')).toBe(false)
      /* A hidden dependent editor must not contribute to the stored value. */
      expect(Object.prototype.hasOwnProperty.call(editor.getValue(), 'femaleSpecific')).toBe(false)

      editor.getEditor('root.gender').setValue('female')
      await settle(editor)
      expect(isVisible(editor, 'root.maleSpecific')).toBe(false)
      expect(isVisible(editor, 'root.femaleSpecific')).toBe(true)
      expect(Object.prototype.hasOwnProperty.call(editor.getValue(), 'maleSpecific')).toBe(false)

      /* Toggle back: the first dependent must reappear. */
      editor.getEditor('root.gender').setValue('male')
      await settle(editor)
      expect(isVisible(editor, 'root.maleSpecific')).toBe(true)
      expect(isVisible(editor, 'root.femaleSpecific')).toBe(false)
    })

    it('keeps the JSON Schema conditional validation path working while dependencies hide fields', async () => {
      editor = await build(schema, { show_errors: 'always' })
      await settle(editor)

      /* The gender-specific editors are driven by legacy options.dependencies. */
      editor.getEditor('root.gender').setValue('other')
      await settle(editor)
      expect(isVisible(editor, 'root.maleSpecific')).toBe(false)
      expect(isVisible(editor, 'root.femaleSpecific')).toBe(false)

      /* The JSON Schema if/then path must still validate (then -> nickname
       * minLength 3) even though that same schema also carries the legacy
       * dependencies that hide the fields above. */
      expect(editor.validate({ gender: 'other', nickname: 'ab' }).some(e => e.message.includes('at least 3 characters'))).toBe(true)
      expect(editor.validate({ gender: 'other', nickname: 'abcd' }).length).toBe(0)
      /* When the discriminator is off, the then branch does not apply. */
      expect(editor.validate({ gender: 'female', nickname: '' }).length).toBe(0)
    })
  })

  describe('rendering and getValue() consistency', () => {
    const schema = {
      type: 'object',
      properties: {
        country: { type: 'string', enum: ['America', 'Canada'], default: 'America' },
        postal_code: { type: 'string' }
      },
      if: { properties: { country: { const: 'America' } } },
      then: { properties: { postal_code: { pattern: '^[0-9]{5}$' } } },
      else: { properties: { postal_code: { pattern: '^[A-Z][0-9][A-Z] [0-9][A-Z][0-9]$' } } }
    }

    it('keeps rendered errors and getValue() consistent across repeated user-like changes', async () => {
      editor = await build(schema, { show_errors: 'always' })
      await settle(editor)

      const steps = [
        { country: 'America', postal_code: '20500' },
        { country: 'Canada', postal_code: '20500' },
        { country: 'Canada', postal_code: 'A1B 2C3' },
        { country: 'America', postal_code: 'A1B 2C3' },
        { country: 'America', postal_code: '20500' }
      ]

      for (const step of steps) {
        editor.getEditor('root.country').setValue(step.country)
        editor.getEditor('root.postal_code').setValue(step.postal_code)
        await settle(editor)

        /* Stored value reflects exactly what was entered. */
        expect(editor.getValue()).toEqual(step)
        /* What is rendered always matches a fresh validation of the value. */
        expect(renderedMatchesValue(editor)).toBe(true)
      }

      /* Final state is valid, so nothing should remain rendered. */
      expect(editor.validation_results.length).toBe(0)
    })
  })
})
