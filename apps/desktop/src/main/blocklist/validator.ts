import { isIP } from 'node:net'
import type { DomainValidationResult } from '@latch/shared'

const RESERVED_NAMES = new Set(['localhost', 'ip6-localhost', 'ip6-loopback'])

const IP_ERROR = 'Enter a domain name, not an IP address'

export function validateDomain(input: string): DomainValidationResult {
  if (!input || !input.trim()) {
    return { valid: false, error: 'Domain cannot be empty' }
  }

  let domain = input.trim().toLowerCase()

  domain = domain.replace(/^https?:\/\//i, '')

  const slashIdx = domain.indexOf('/')
  if (slashIdx !== -1) domain = domain.slice(0, slashIdx)

  if (isIP(domain)) {
    return { valid: false, error: IP_ERROR }
  }

  const colonIdx = domain.lastIndexOf(':')
  if (colonIdx !== -1) {
    const maybePort = domain.slice(colonIdx + 1)
    if (/^\d+$/.test(maybePort)) {
      domain = domain.slice(0, colonIdx)
    }
  }

  if (!domain) {
    return { valid: false, error: 'Could not parse domain from input' }
  }

  if (isIP(domain)) {
    return { valid: false, error: IP_ERROR }
  }

  if (RESERVED_NAMES.has(domain)) {
    return { valid: false, error: 'This address cannot be blocked' }
  }

  if (domain.includes('*')) {
    return { valid: false, error: 'Wildcards are not allowed. Enter each domain on its own.' }
  }

  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(domain)) {
    return { valid: false, error: 'Invalid domain format' }
  }

  if (!domain.includes('.')) {
    return { valid: false, error: 'Domain must include a TLD (e.g. reddit.com)' }
  }

  return { valid: true, normalized: domain }
}
