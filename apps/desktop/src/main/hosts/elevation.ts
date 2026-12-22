import { execSync } from 'child_process'
import * as path from 'path'
import * as fs from 'fs'
import * as os from 'os'
import { app } from 'electron'

const INSTALLED_HELPER = '/usr/local/bin/latch-helper'
const INSTALLED_PLIST = '/Library/LaunchDaemons/com.latch.helper.plist'

export type HelperState = 'missing' | 'outdated' | 'current'

export function getResourcesPath(): string {
  const override = process.env.LATCH_RESOURCES_PATH
  if (override) {
    return override
  }
  if (app?.isPackaged) {
    return process.resourcesPath
  }
  return path.join(__dirname, '..', '..', '..', 'resources')
}

function requireExistingPath(filePath: string, label: string): void {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing ${label} at ${filePath}`)
  }
}

function createTempScript(prefix: string, lines: string[]): { tempDir: string; scriptPath: string } {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`))
  const scriptPath = path.join(tempDir, 'run.sh')
  fs.writeFileSync(scriptPath, lines.join('\n') + '\n', { mode: 0o700 })
  return { tempDir, scriptPath }
}

function runPrivilegedScript(prefix: string, lines: string[]): void {
  const { tempDir, scriptPath } = createTempScript(prefix, lines)
  try {
    execSync(`osascript -e 'do shell script quoted form of "${scriptPath}" with administrator privileges'`)
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
}

function bundledHelper(): { helperBin: string; plist: string } {
  const dir = path.join(getResourcesPath(), 'helper-mac')
  return {
    helperBin: path.join(dir, 'latch-helper'),
    plist: path.join(dir, 'com.latch.helper.plist'),
  }
}

export function installMacHelper(): void {
  const { helperBin, plist } = bundledHelper()
  requireExistingPath(helperBin, 'helper binary')
  requireExistingPath(plist, 'helper plist')

  const scriptLines = [
    '#!/bin/sh',
    'set -e',
    `launchctl bootout system ${INSTALLED_PLIST} 2>/dev/null || true`,
    'mkdir -p /usr/local/bin',
    `rm -f ${INSTALLED_HELPER}`,
    `cp "${helperBin}" ${INSTALLED_HELPER}`,
    `xattr -d com.apple.quarantine ${INSTALLED_HELPER} 2>/dev/null || true`,
    `chmod 755 ${INSTALLED_HELPER}`,
    `cp "${plist}" ${INSTALLED_PLIST}`,
    'for attempt in 1 2 3 4 5; do',
    `  if launchctl bootstrap system ${INSTALLED_PLIST}; then exit 0; fi`,
    '  sleep 1',
    'done',
    'exit 1',
  ]

  runPrivilegedScript('latch-install', scriptLines)
}

function sameContent(a: string, b: string): boolean {
  return fs.readFileSync(a).equals(fs.readFileSync(b))
}

export function getHelperState(installedBin = INSTALLED_HELPER, installedPlist = INSTALLED_PLIST): HelperState {
  if (!fs.existsSync(installedBin) || !fs.existsSync(installedPlist)) return 'missing'
  const { helperBin, plist } = bundledHelper()
  if (!fs.existsSync(helperBin) || !fs.existsSync(plist)) return 'current'
  return sameContent(installedBin, helperBin) && sameContent(installedPlist, plist) ? 'current' : 'outdated'
}

export function uninstallMacHelper(): void {
  const scriptLines = [
    '#!/bin/sh',
    `launchctl bootout system "${INSTALLED_PLIST}" 2>/dev/null || true`,
    `rm -f "${INSTALLED_PLIST}"`,
    `rm -f "${INSTALLED_HELPER}"`,
    'rm -f /var/db/latch-block',
  ]
  runPrivilegedScript('latch-uninstall', scriptLines)
}
