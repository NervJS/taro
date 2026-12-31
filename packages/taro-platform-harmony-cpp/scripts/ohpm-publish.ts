import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'

import { PKG_NAME, PKG_VERSION, STATIC_FOLDER_NAME } from '../src/utils/constant'

const workspaceRoot = path.dirname(__dirname)
const maxErrorLines = 24
const maxErrorLength = 400

// OHPM 5.0.16 reads raw TTY chunks and discards chunks containing control
// characters. Wait for its mask before sending Enter, never a fixed sleep.
const publishScript = String.raw`
# stdout is captured privately by spawnSync. Only emit wrapper status on stderr.
log_user 1
set code $env(OHPM_INPUT)
unset env(OHPM_INPUT)
set args [list ohpm publish --publish_id $code $env(HAR_PATH)]
if {$env(HAR_TAG) ne ""} { lappend args --tag $env(HAR_TAG) }
spawn -noecho {*}$args

proc stop {reason status} {
  puts stderr $reason
  catch {exec /bin/kill -KILL [exp_pid]}
  catch {close}
  wait
  exit $status
}

set stage prompt
set timeout 120
expect {
  -re {(?i)passphrase of the private key:} {
    if {$stage ne "prompt"} { stop "repeated passphrase prompt" 1 }
    send -- $code
    set stage input
    set timeout 10
    exp_continue
  }
  -exact "*" {
    if {$stage ne "input"} { exp_continue -continue_timer }
    send -- "\r"
    set stage completion
    set timeout 300
    exp_continue
  }
  timeout { stop "timeout during $stage" 124 }
  eof {
    set result [wait]
    if {[lindex $result 2] != 0 || [lindex $result 4] eq "CHILDKILLED"} {
      puts stderr "abnormal termination during $stage"
      exit 1
    }
    set status [lindex $result 3]
    if {$status == 0 && $stage ne "completion"} {
      puts stderr "unexpected EOF during $stage"
      exit 1
    }
    if {$status != 0} { puts stderr "exit $status during $stage" }
    exit $status
  }
}
`

function failureCode (error: Error | undefined, status: number | null): number {
  if (error && 'code' in error && error.code === 'ETIMEDOUT') return 124
  return status || 1
}

// OHPM prefixes only the first line of a registry validation response.
function validationErrors (output: string, code: string) {
  const clean = stripVTControlCharacters(output)
    .replaceAll(code, '[redacted]')
    .replace(/https?:\/\/[^\s]+/gi, '[url]')
  const errors = new Set<string>()
  let inValidation = false
  for (const line of clean.split(/[\r\n]+/)) {
    const entry = line.match(/ohpm\s+ERROR:\s*(.+)/i)?.[1]
    if (entry || /^\s*ohpm\s+(?:INFO|WARN|DEBUG|ERROR|FATAL):/i.test(line)) {
      inValidation = /Multiple OHPM package validation errors:/i.test(entry || '')
    }
    const message = (entry || (inValidation ? line : '')).trim()
    if (!message || /::|##\[|\p{Cc}|authorization|bearer|password|passphrase|token|secret|publish[_-]?id|signature\s*[:=]|private.key|cookie|-----|[a-z0-9+/=_-]{40,}/iu.test(message)) continue
    errors.add(message.slice(0, maxErrorLength))
    if (errors.size >= maxErrorLines) break
  }
  return errors
}

// Expect may capture terminal echo and Tcl exceptions containing the command.
function reportFailure (output: string, diagnostic: string, code: string, status: number) {
  const reason = diagnostic.split(/\r?\n/).find(line =>
    /^(?:(?:exit \d+|abnormal termination|unexpected EOF|timeout) during (?:prompt|input|completion)|repeated passphrase prompt)$/.test(line)
  )
  console.error('OHPM failed:', reason || 'exit ' + status)
  for (const message of validationErrors(output, code)) console.error('OHPM error:', message)
}

function main (): number {
  const args = process.argv.slice(2)
  const code = args.length === 0
    ? process.env.OHPM_PUBLISH_CODE
    : args.length === 2 && args[0] === '--' ? args[1] : undefined
  delete process.env.OHPM_PUBLISH_CODE
  if (!code?.trim() || /\p{Cc}/u.test(code)) {
    console.error('OHPM requires a publish code via OHPM_PUBLISH_CODE or after --')
    return 1
  }
  const harPath = path.resolve(workspaceRoot, STATIC_FOLDER_NAME, `${PKG_NAME}-${PKG_VERSION}.har`)
  if (!fs.statSync(harPath, { throwIfNoEntry: false })?.isFile()) {
    console.error('OHPM HAR not found')
    return 1
  }

  return publishHar(harPath, code)
}

function publishHar (harPath: string, code: string): number {
  const home = os.homedir() === '/github/home' ? '/root' : os.homedir()
  const config = spawnSync('ohpm', ['config', 'set', 'key_path', path.join(home, '.ssh/taro_harmony')], {
    cwd: workspaceRoot, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL'
  })
  if (config.error || config.status !== 0) {
    console.error('OHPM key path configuration failed')
    const status = failureCode(config.error, config.status)
    reportFailure([config.stdout, config.stderr].join('\n'), '', code, status)
    return status
  }

  // OHPM publish rejects existing tags, so each prerelease needs its own tag.
  const tag = PKG_VERSION.includes('-') ? `taro-${PKG_VERSION}` : ''
  // Unlike -c, file mode propagates Tcl errors such as a failed spawn.
  const result = spawnSync('expect', ['-N', '-n', '-f', '-'], {
    input: publishScript,
    cwd: workspaceRoot,
    env: { ...process.env, OHPM_INPUT: code, HAR_PATH: harPath, HAR_TAG: tag },
    encoding: 'utf8',
    timeout: 450000,
    killSignal: 'SIGKILL'
  })
  if (result.error || result.status !== 0 || /ohpm\s+ERROR:/i.test(result.stdout || '')) {
    const status = failureCode(result.error, result.status)
    reportFailure(result.stdout || '', result.stderr || '', code, status)
    return status
  }
  return 0
}

process.exitCode = main()
