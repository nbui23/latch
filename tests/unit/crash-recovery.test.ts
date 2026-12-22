import { describe, it, expect } from 'vitest'
import { getRecoveryPolicy } from '../../apps/desktop/src/main/hosts/crash-recovery.js'

describe('getRecoveryPolicy — 7-row policy table', () => {
  it('idle status + markers present → auto-clean (no dialog)', () => {
    const p = getRecoveryPolicy('idle', true)
    expect(p.action).toBe('auto-clean')
    expect(p.requiresDialog).toBe(false)
  })

  it('idle status + no markers → none (no-op)', () => {
    const p = getRecoveryPolicy('idle', false)
    expect(p.action).toBe('none')
    expect(p.requiresDialog).toBe(false)
  })

  it('starting + no markers → reset to idle (AC-17: crash before write_block)', () => {
    const p = getRecoveryPolicy('starting', false)
    expect(p.action).toBe('reset')
    expect(p.requiresDialog).toBe(false)
  })

  it('starting + markers present → dialog (AC-18: crash after write_block)', () => {
    const p = getRecoveryPolicy('starting', true)
    expect(p.action).toBe('dialog')
    expect(p.requiresDialog).toBe(true)
  })

  it('active + markers present → dialog (mid-session crash)', () => {
    const p = getRecoveryPolicy('active', true)
    expect(p.action).toBe('dialog')
    expect(p.requiresDialog).toBe(true)
  })

  it('active + no markers → reset to idle', () => {
    const p = getRecoveryPolicy('active', false)
    expect(p.action).toBe('reset')
    expect(p.requiresDialog).toBe(false)
  })

  it('stopping + markers present → auto-clean (AC-19: crash before remove_block)', () => {
    const p = getRecoveryPolicy('stopping', true)
    expect(p.action).toBe('auto-clean')
    expect(p.requiresDialog).toBe(false)
  })

  it('stopping + no markers → reset to idle (AC-20: crash after remove_block)', () => {
    const p = getRecoveryPolicy('stopping', false)
    expect(p.action).toBe('reset')
    expect(p.requiresDialog).toBe(false)
  })

  it('recovering + markers → auto-clean', () => {
    const p = getRecoveryPolicy('recovering', true)
    expect(p.action).toBe('auto-clean')
    expect(p.requiresDialog).toBe(false)
  })

  it('helper_unavailable + no markers → none', () => {
    const p = getRecoveryPolicy('helper_unavailable', false)
    expect(p.action).toBe('none')
    expect(p.requiresDialog).toBe(false)
  })
})

describe('OR-semantics: either condition alone triggers recovery', () => {
  it('idle + markers alone is treated as stale (auto-clean)', () => {
    const p = getRecoveryPolicy('idle', true)
    expect(p.action).toBe('auto-clean')
  })

  it('starting alone (no markers) is treated as stale (reset)', () => {
    const p = getRecoveryPolicy('starting', false)
    expect(p.action).toBe('reset')
  })
})
