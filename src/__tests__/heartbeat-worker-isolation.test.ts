import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Contract tests for the tudor-pi heartbeat worker isolation.
//
// tudor-pi rationale: pi natively supports isolated sub-agents via the
// PI_CODING_AGENT_DIR env var (pi's config dir override, see
// pi-coding-agent docs/usage.md:285). The Marveen version used a complex
// symlink tree of ~/.claude/ + settings.json enabledPlugins:{} override
// + macOS Keychain auth bridge -- all Claude-specific. The pi-native
// version uses a SINGLE fresh empty dir as PI_CODING_AGENT_DIR. No
// symlinks, no settings.json, no auth bridge: the sub-agent starts with
// a clean session, no inherited skills, no inherited credentials.
//
// The pi-mcp-adapter package reads .mcp.json natively. An empty
// `mcpServers` map ensures the heartbeat sub-agent loads zero MCP
// servers (the data is collected by the parent process and passed in the
// prompt).

const SRC = readFileSync(join(__dirname, '../heartbeat.ts'), 'utf-8')

describe('heartbeat worker cwd + PI_CODING_AGENT_DIR isolation (tudor-pi)', () => {
  it('uses PI_CODING_AGENT_DIR as the load-bearing override (pi native config dir env var)', () => {
    expect(SRC).toMatch(/PI_CODING_AGENT_DIR/)
    expect(SRC).toMatch(/HEARTBEAT_CONFIG_DIR/)
  })

  it('passes PI_CODING_AGENT_DIR to runAgent via the env override', () => {
    // runAgent's 6th positional arg is env: Record<string, string | undefined>.
    // PI_CODING_AGENT_DIR must travel through that channel to reach the
    // pi SDK-spawned sub-agent.
    expect(SRC).toMatch(/runAgent\([^)]+PI_CODING_AGENT_DIR/)
  })

  it('does NOT use CLAUDE_CONFIG_DIR (Claude-specific, removed in pi-native version)', () => {
    // The whole point of Phase H: the pi-native version uses
    // PI_CODING_AGENT_DIR instead of CLAUDE_CONFIG_DIR.
    expect(SRC).not.toMatch(/CLAUDE_CONFIG_DIR/)
  })

  it('does NOT use Claude-specific symlink logic (no ~/.claude/ passthrough)', () => {
    // The pi-native version creates a fresh empty config dir, not a
    // symlink tree from ~/.claude/. Symlinks, homedir() reads, and
    // readdirSync loops are all gone.
    expect(SRC).not.toMatch(/symlinkSync/)
    expect(SRC).not.toMatch(/homedir\(\)/)
    expect(SRC).not.toMatch(/readdirSync/)
  })

  it('does NOT use Claude-specific enabledPlugins override (pi has no such concept)', () => {
    // pi has no `enabledPlugins` map -- that's a Claude Code concept.
    // The HEARTBEAT_DISABLED_PLUGINS list and settings.json override
    // are gone.
    expect(SRC).not.toMatch(/HEARTBEAT_DISABLED_PLUGINS/)
    expect(SRC).not.toMatch(/enabledPlugins/)
    expect(SRC).not.toMatch(/telegram@claude-plugins-official/)
    expect(SRC).not.toMatch(/slack-channel@marveen-marketplace/)
  })

  it('does NOT use macOS Keychain auth bridge (Claude-specific, removed)', () => {
    // The pi-native version has no .credentials.json and no
    // `security find-generic-password` invocation. pi handles auth
    // via its own provider system (PI_PROVIDER, PI_MODEL env vars).
    expect(SRC).not.toMatch(/readClaudeCodeOauthJson/)
    expect(SRC).not.toMatch(/Claude Code-credentials/)
    expect(SRC).not.toMatch(/\.credentials\.json/)
  })

  it('does NOT use .claude.json MCP bridge (Claude-specific, removed)', () => {
    // The pi-native version has no .claude.json passthrough. pi's
    // MCP config lives in .mcp.json (read by pi-mcp-adapter).
    expect(SRC).not.toMatch(/\.claude\.json/)
    expect(SRC).not.toMatch(/lstatSync/)
    expect(SRC).not.toMatch(/isSymbolicLink/)
  })

  it('creates a fresh empty PI_CODING_AGENT_DIR (clean session, no inheritance)', () => {
    // The sub-agent gets a brand-new config dir, not a symlink tree
    // from anywhere. mkdirSync with recursive: true, no contents.
    expect(SRC).toMatch(/mkdirSync\(HEARTBEAT_CONFIG_DIR[^)]*recursive: true/)
  })

  it('keeps the empty .mcp.json -- pi-mcp-adapter reads it (zero MCP servers)', () => {
    // The empty `mcpServers` map means the heartbeat sub-agent loads no
    // MCP servers (the data is collected by the parent process and
    // passed in the prompt).
    expect(SRC).toMatch(/"mcpServers":\{\}/)
  })

  it('writes a .hidden-from-dashboard sentinel so the worker does not show up in the UI', () => {
    // listAgentNames() filters out any subdir of agents/ that contains
    // this sentinel file.
    expect(SRC).toMatch(/\.hidden-from-dashboard/)
  })

  it('uses HEARTBEAT_AGENT_CWD for cwd isolation (sub-agent cwd ≠ PROJECT_ROOT)', () => {
    // The sub-agent runs in agents/heartbeat-worker, not in PROJECT_ROOT,
    // so it does not inherit the parent project's per-cwd session/lock state.
    expect(SRC).toMatch(/HEARTBEAT_AGENT_CWD/)
    expect(SRC).toMatch(/agents.*heartbeat-worker/)
  })

  it('the config dir lives INSIDE the worker cwd (agents/heartbeat-worker/.pi-config)', () => {
    expect(SRC).toMatch(/HEARTBEAT_CONFIG_DIR\s*=\s*join\(HEARTBEAT_AGENT_CWD/)
    expect(SRC).toMatch(/\.pi-config/)
  })
})
