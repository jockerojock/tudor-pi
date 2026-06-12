import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile, chmod, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { runTudorPiCli } from '../cli/tudor-pi.js'

// Capture pattern: each test gets its own stdout/stderr buffer
type Capture = { stdout: string[]; stderr: string[] }

function capture(): Capture {
  return { stdout: [], stderr: [] }
}

function captureOutput(c: Capture) {
  return {
    write: (v: string) => c.stdout.push(v),
    error: (v: string) => c.stderr.push(v)
  }
}

describe('tudor-pi CLI', () => {
  describe('help and unknown commands', () => {
    it('prints help when no command is given and exits with code 1', async () => {
      const c = capture()
      const exit = await runTudorPiCli([], process.env, captureOutput(c))
      expect(exit).toBe(1)
      expect(c.stdout.join('')).toContain('tudor-pi CLI')
      expect(c.stdout.join('')).toContain('Usage:')
      expect(c.stdout.join('')).toContain('health')
      expect(c.stdout.join('')).toContain('backup')
      expect(c.stdout.join('')).toContain('restore:dry-run')
    })

    it('prints help when --help is given and exits with code 0', async () => {
      const c = capture()
      const exit = await runTudorPiCli(['--help'], process.env, captureOutput(c))
      expect(exit).toBe(0)
      expect(c.stdout.join('')).toContain('tudor-pi CLI')
    })

    it('prints help when help is given and exits with code 0', async () => {
      const c = capture()
      const exit = await runTudorPiCli(['help'], process.env, captureOutput(c))
      expect(exit).toBe(0)
      expect(c.stdout.join('')).toContain('tudor-pi CLI')
    })

    it('rejects unknown commands with exit code 2 and prints help', async () => {
      const c = capture()
      const exit = await runTudorPiCli(['unknown-cmd'], process.env, captureOutput(c))
      expect(exit).toBe(2)
      expect(c.stderr.join('')).toContain('Unknown command: unknown-cmd')
      expect(c.stdout.join('')).toContain('tudor-pi CLI')
    })
  })

  describe('safety: no plaintext vault secrets are printed', () => {
    it('help text never prints a vault secret pattern', async () => {
      const c = capture()
      const secretValue = 'sk-supersecretvalue1234567890abcdef'
      await runTudorPiCli(['help'], process.env, captureOutput(c))
      const allOutput = c.stdout.join('') + c.stderr.join('')
      expect(allOutput).not.toContain(secretValue)
    })

    it('unknown-command error never echoes the input', async () => {
      const c = capture()
      const secretValue = 'sk-supersecretvalue1234567890abcdef'
      await runTudorPiCli([secretValue], process.env, captureOutput(c))
      const allOutput = c.stdout.join('') + c.stderr.join('')
      expect(allOutput).not.toContain(secretValue)
    })
  })

  describe('restore:dry-run with a real backup archive', () => {
    let home: string
    let tudorPiHome: string
    let backupDir: string
    let archivePath: string
    let manifestPath: string

    beforeEach(async () => {
      home = await mkdtemp(join(tmpdir(), 'tudor-pi-cli-'))
      tudorPiHome = join(home, 'tudor-pi-home')
      backupDir = join(home, 'backups')

      await mkdir(join(tudorPiHome, 'vault'), { recursive: true })
      await writeFile(join(tudorPiHome, 'state.txt'), 'sample state')
      await writeFile(join(tudorPiHome, 'vault', 'data.json'), '{"k":"v"}')
    })

    afterEach(async () => {
      await rm(home, { recursive: true, force: true })
    })

    it('creates a backup via the backup-tudor-pi.sh script and validates it via restore:dry-run', async () => {
      // Run backup
      const backupCapture = capture()
      const backupExit = await runTudorPiCli(
        ['backup', '--home', tudorPiHome, '--backupDir', backupDir, '--prefix', 'tudor-pi-cli'],
        process.env,
        captureOutput(backupCapture)
      )
      expect(backupExit).toBe(0)
      expect(backupCapture.stdout.join('')).toContain('Backup created:')
      expect(backupCapture.stdout.join('')).toContain('manifest:')
      expect(backupCapture.stdout.join('')).toContain('sha256:')

      // Extract archive path
      const archiveLine = backupCapture.stdout
        .join('')
        .split('\n')
        .find((line) => line.includes('archive:'))
      expect(archiveLine).toBeDefined()
      archivePath = archiveLine!.replace('archive:', '').trim()
      manifestPath = archivePath.replace('.tar.gz', '.manifest.json')

      expect(existsSync(archivePath)).toBe(true)
      expect(existsSync(manifestPath)).toBe(true)

      // Run restore:dry-run
      const restoreCapture = capture()
      const restoreExit = await runTudorPiCli(
        ['restore:dry-run', '--home', tudorPiHome, '--backupFile', archivePath],
        process.env,
        captureOutput(restoreCapture)
      )
      expect(restoreExit).toBe(0)
      expect(restoreCapture.stdout.join('')).toContain('Dry-run restore validation passed')
    })

    it('rejects restore:dry-run when --backupFile is missing', async () => {
      const c = capture()
      const exit = await runTudorPiCli(
        ['restore:dry-run', '--home', tudorPiHome],
        process.env,
        captureOutput(c)
      )
      expect(exit).toBe(2)
      expect(c.stderr.join('')).toContain('--backupFile')
    })

    it('rejects restore:dry-run when backup file does not exist', async () => {
      const c = capture()
      const exit = await runTudorPiCli(
        ['restore:dry-run', '--home', tudorPiHome, '--backupFile', '/nonexistent/file.tar.gz'],
        process.env,
        captureOutput(c)
      )
      expect(exit).toBe(1)
      expect(c.stderr.join('')).toContain('does not exist')
    })

    it('rejects restore:dry-run when backup checksum does not match manifest', async () => {
      // Create a backup, then corrupt it
      const backupCapture = capture()
      await runTudorPiCli(
        ['backup', '--home', tudorPiHome, '--backupDir', backupDir, '--prefix', 'tudor-pi-cli'],
        process.env,
        captureOutput(backupCapture)
      )
      const archiveLine = backupCapture.stdout
        .join('')
        .split('\n')
        .find((line) => line.includes('archive:'))
      archivePath = archiveLine!.replace('archive:', '').trim()

      // Read the archive and append garbage to corrupt the checksum
      const original = await readFile(archivePath)
      await writeFile(archivePath, Buffer.concat([original, Buffer.from('corrupted')]))

      const c = capture()
      const exit = await runTudorPiCli(
        ['restore:dry-run', '--home', tudorPiHome, '--backupFile', archivePath],
        process.env,
        captureOutput(c)
      )
      expect(exit).toBe(1)
      expect(c.stderr.join('')).toContain('checksum mismatch')
    })
  })

  describe('API commands: graceful failure without a server', () => {
    it('health command fails clearly when no server is running', async () => {
      const c = capture()
      const exit = await runTudorPiCli(
        ['health', '--baseUrl', 'http://127.0.0.1:1'],
        process.env,
        captureOutput(c)
      )
      expect(exit).toBe(1)
      expect(c.stderr.join('')).toMatch(/tudor-pi API \/api\/status failed|fetch failed|TypeError/)
    })

    it('summary command fails clearly when no server is running', async () => {
      const c = capture()
      const exit = await runTudorPiCli(
        ['summary', '--baseUrl', 'http://127.0.0.1:1'],
        process.env,
        captureOutput(c)
      )
      expect(exit).toBe(1)
      expect(c.stderr.join('')).toMatch(/tudor-pi API \/api\/overview failed|fetch failed|TypeError/)
    })

    it('redacts secret values from API error output', async () => {
      // Use a simple fetch mocking approach
      const originalFetch = global.fetch
      global.fetch = vi.fn(async () => {
        return new Response(
          JSON.stringify({ error: 'leaked: sk-leakedsecretvalue1234567890' }),
          { status: 500, headers: { 'content-type': 'application/json' } }
        )
      }) as typeof fetch

      const c = capture()
      const exit = await runTudorPiCli(
        ['health', '--baseUrl', 'http://127.0.0.1:3420'],
        process.env,
        captureOutput(c)
      )

      global.fetch = originalFetch

      expect(exit).toBe(1)
      const allOutput = c.stdout.join('') + c.stderr.join('')
      expect(allOutput).not.toContain('sk-leakedsecretvalue1234567890')
      expect(allOutput).toContain('[redacted]')
    })
  })
})
