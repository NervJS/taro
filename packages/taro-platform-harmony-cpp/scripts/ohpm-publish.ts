import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { PKG_NAME, PKG_VERSION, STATIC_FOLDER_NAME } from '../src/utils/constant'

const workspaceRoot = path.dirname(__dirname)

// OHPM 5.0.16 reads raw TTY chunks and discards chunks containing control
// characters. Wait for its mask before sending Enter, never a fixed sleep.
const publishScript = String.raw`
log_user 0
set code $env(OHPM_INPUT)
unset env(OHPM_INPUT)
set args [list ohpm publish --publish_id $code $env(HAR_PATH)]
if {$env(HAR_TAG) ne ""} { lappend args --tag $env(HAR_TAG) }
spawn -noecho {*}$args

proc stop {reason status} {
  puts $reason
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
      puts "abnormal termination during $stage"
      exit 1
    }
    set status [lindex $result 3]
    if {$status == 0 && $stage ne "completion"} {
      puts "unexpected EOF during $stage"
      exit 1
    }
    if {$status != 0} { puts "exit $status during $stage" }
    exit $status
  }
}
`

function failureCode (error: Error | undefined, status: number | null): number {
  if (error && 'code' in error && error.code === 'ETIMEDOUT') return 124
  return status || 1
}

function main (): number {
  const [, , separator, code, ...extra] = process.argv
  if (separator !== '--' || !code?.trim() || /\p{Cc}/u.test(code) || extra.length) {
    console.error('OHPM requires exactly one publish code after --')
    return 1
  }
  const harPath = path.resolve(workspaceRoot, STATIC_FOLDER_NAME, `${PKG_NAME}-${PKG_VERSION}.har`)
  if (!fs.statSync(harPath, { throwIfNoEntry: false })?.isFile()) {
    console.error('OHPM HAR not found')
    return 1
  }

  const home = os.homedir() === '/github/home' ? '/root' : os.homedir()
  const config = spawnSync('ohpm', ['config', 'set', 'key_path', path.join(home, '.ssh/taro_harmony')], {
    cwd: workspaceRoot, stdio: 'ignore', timeout: 30000, killSignal: 'SIGKILL'
  })
  if (config.error || config.status !== 0) {
    console.error('OHPM key path configuration failed')
    return failureCode(config.error, config.status)
  }

  const tag = PKG_VERSION.match(/-([^.\s]+)\.\d+$/)?.[1] || ''
  // Unlike -c, file mode propagates Tcl errors such as a failed spawn.
  const result = spawnSync('expect', ['-N', '-n', '-f', '-'], {
    input: publishScript,
    cwd: workspaceRoot,
    env: { ...process.env, OHPM_INPUT: code, HAR_PATH: harPath, HAR_TAG: tag },
    encoding: 'utf8',
    timeout: 450000,
    killSignal: 'SIGKILL'
  })
  if (result.error || result.status !== 0) {
    // Only the wrapper's diagnostics are safe. Tcl errors may include the command.
    const status = failureCode(result.error, result.status)
    console.error('OHPM failed:', result.stdout?.trim() || result.signal || status)
    return status
  }
  return 0
}

process.exitCode = main()
