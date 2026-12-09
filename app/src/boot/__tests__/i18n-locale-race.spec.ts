import { describe, expect, it } from 'vitest'
import { i18n, setLocale } from 'src/boot/i18n'

/**
 * Regression tests for overlapping locale switches.
 *
 * `setCurrentLocale` loads language packs asynchronously. When two switches
 * overlap (the boot-time default and a user choice made immediately after
 * mount), a slower in-flight request must never overwrite the most recent
 * locale. A monotonic request token guards every asynchronous write.
 */
describe('setLocale concurrent switches', () => {
  it('keeps the most recent locale when two switches overlap', async () => {
    // Start a switch to en-us and, before it settles, request ca. Both run
    // concurrently; ca is the latest request and must win.
    const first = setLocale('en-us')
    const second = setLocale('ca')
    await Promise.all([first, second])

    expect(i18n.global.locale.value).toBe('ca')
  })

  it('a slower earlier request cannot overwrite a newer choice', async () => {
    // Interleave at microtask granularity to maximize the chance that the
    // first request is still loading messages when the second starts.
    const first = setLocale('en-us')
    await Promise.resolve()
    const second = setLocale('ca')
    await Promise.all([first, second])

    expect(i18n.global.locale.value).toBe('ca')

    // The winning locale stays stable after the event loop drains.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(i18n.global.locale.value).toBe('ca')
  })

  it('applies sequential switches in order once each is awaited', async () => {
    await setLocale('en-us')
    expect(i18n.global.locale.value).toBe('en-us')
    await setLocale('ca')
    expect(i18n.global.locale.value).toBe('ca')
    await setLocale('en-gb')
    expect(i18n.global.locale.value).toBe('en-gb')
  })

  it('resolves the final locale correctly across a rapid burst of switches', async () => {
    // Fire several switches without awaiting; only the last requested locale
    // may remain applied once everything settles.
    const pending = [
      setLocale('en-us'),
      setLocale('es'),
      setLocale('fr'),
      setLocale('ca'),
    ]
    await Promise.all(pending)
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(i18n.global.locale.value).toBe('ca')
  })
})
