import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

type CliOutput = {
  write: (value: string) => void;
  error: (value: string) => void;
};

type CliOptions = {
  baseUrl: string;
  tudorPiHome: string;
  backupDir?: string | undefined;
  backupFile?: string | undefined;
  backupPrefix?: string | undefined;
};

type CliResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

const DEFAULT_BASE_URL = "http://127.0.0.1:3420";
const DEFAULT_TUDOR_PI_HOME = ".tudor-pi";
const ROOT_DIR = (() => {
  const cliPath = fileURLToPath(import.meta.url);
  const marker = "/src/cli/";
  if (cliPath.includes(marker)) {
    return cliPath.slice(0, cliPath.indexOf(marker));
  }
  return dirname(dirname(dirname(cliPath)));
})();

function help(output: CliOutput): void {
  output.write(`tudor-pi CLI

Usage:
  tudor-pi health [--baseUrl http://127.0.0.1:3420]
  tudor-pi summary [--baseUrl http://127.0.0.1:3420]
  tudor-pi production:check
  tudor-pi backup [--home .tudor-pi] [--backupDir .tudor-pi/backups] [--prefix tudor-pi-home]
  tudor-pi restore:dry-run --backupFile /path/to/archive.tar.gz [--home .tudor-pi]

Commands:
  health             Fetch tudor-pi /api/status without sending LLM prompts.
  summary            Fetch redacted dashboard summary from /api/overview without sending LLM prompts.
  production:check   Run the deterministic production readiness checklist.
  backup             Create a tudor-pi-owned backup archive through the backup script.
  restore:dry-run    Validate a backup archive without changing files.

Safety:
  CLI API commands only read tudor-pi API state.
  Backup and restore commands use child processes with argument arrays, not shell strings.
  No command prints plaintext vault secrets.
`);
}

function parseFlags(argv: string[]): CliOptions {
  const options: CliOptions = {
    baseUrl: process.env.TUDOR_PI_API_BASE_URL ?? DEFAULT_BASE_URL,
    tudorPiHome: process.env.TUDOR_PI_HOME ?? DEFAULT_TUDOR_PI_HOME
  };

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (value === undefined) {
      continue;
    }

    if (flag === "--baseUrl") {
      options.baseUrl = value;
      index += 1;
    } else if (flag === "--home") {
      options.tudorPiHome = value;
      index += 1;
    } else if (flag === "--backupDir") {
      options.backupDir = value;
      index += 1;
    } else if (flag === "--backupFile") {
      options.backupFile = value;
      index += 1;
    } else if (flag === "--prefix") {
      options.backupPrefix = value;
      index += 1;
    }
  }

  return options;
}

function redact(value: unknown): unknown {
  if (typeof value === "string") {
    return value
      .replace(/([A-Z0-9_]*(?:API_KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*=)[^\s,}]+/gi, "$1[redacted]")
      .replace(/secret-[A-Za-z0-9_-]+/g, "secret-[redacted]")
      .replace(/sk-[A-Za-z0-9_-]{10,}/g, "sk-[redacted]");
  }

  if (Array.isArray(value)) {
    return value.map((item) => redact(item));
  }

  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = redact(item);
    }
    return value;
  }

  return value;
}

async function apiGet<T>(baseUrl: string, path: string): Promise<T> {
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, "");
  const response = await fetch(`${normalizedBaseUrl}${path}`);
  const text = await response.text();
  let json: unknown = undefined;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    json = text;
  }

  if (!response.ok) {
    throw new Error(`tudor-pi API ${path} failed with ${response.status}: ${text}`);
  }

  return redact(json) as T;
}

function runScript(args: string[], env: NodeJS.ProcessEnv, output: CliOutput): CliResult {
  const result = spawnSync("bash", args, {
    cwd: ROOT_DIR,
    env,
    encoding: "utf8"
  });

  if (result.error !== undefined) {
    output.error(result.error.message);
    return { exitCode: 1, stdout: "", stderr: result.error.message };
  }

  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  if (stdout.length > 0) {
    output.write(stdout);
  }
  if (stderr.length > 0) {
    output.error(stderr);
  }

  return {
    exitCode: result.status ?? 1,
    stdout: redact(stdout) as string,
    stderr: redact(stderr) as string
  };
}

export async function runTudorPiCli(argv: string[], env: NodeJS.ProcessEnv = process.env, output: CliOutput = {
  write: (value: string) => process.stdout.write(value),
  error: (value: string) => process.stderr.write(value)
}): Promise<number> {
  const command = argv[0];
  if (command === undefined || command === "help" || command === "--help" || command === "-h") {
    help(output);
    return command === undefined ? 1 : 0;
  }

  const options = parseFlags(argv.slice(1));

  try {
    if (command === "health") {
      const health = await apiGet<{ status: string; schemaVersion: number }>(options.baseUrl, "/api/status");
      output.write(`${JSON.stringify(redact(health), null, 2)}\n`);
      return 0;
    }

    if (command === "summary") {
      const summary = await apiGet<unknown>(options.baseUrl, "/api/overview");
      output.write(`${JSON.stringify(redact(summary), null, 2)}\n`);
      return 0;
    }

    if (command === "production:check") {
      const result = runScript(["scripts/production-readiness.sh"], env, output);
      return result.exitCode;
    }

    if (command === "backup") {
      const script = `${ROOT_DIR}/scripts/backup-tudor-pi.sh`;
      if (!existsSync(script)) {
        output.error(`backup script missing: ${script}`);
        return 1;
      }
      const scriptEnv: NodeJS.ProcessEnv = {
        ...env,
        TUDOR_PI_HOME: options.tudorPiHome
      };
      const scriptArgs = [script];
      if (options.backupDir !== undefined) {
        scriptEnv.BACKUP_DIR = options.backupDir;
      }
      if (options.backupPrefix !== undefined) {
        scriptEnv.BACKUP_PREFIX = options.backupPrefix;
      }
      const result = runScript(scriptArgs, scriptEnv, output);
      return result.exitCode;
    }

    if (command === "restore:dry-run") {
      if (options.backupFile === undefined) {
        output.error("restore:dry-run requires --backupFile");
        return 2;
      }
      const script = `${ROOT_DIR}/scripts/restore-tudor-pi.sh`;
      if (!existsSync(script)) {
        output.error(`restore script missing: ${script}`);
        return 1;
      }
      const result = runScript([script, "--dry-run"], {
        ...env,
        TUDOR_PI_HOME: options.tudorPiHome,
        BACKUP_FILE: options.backupFile
      }, output);
      return result.exitCode;
    }

    output.error(`Unknown command: ${redact(command) as string}`);
    help(output);
    return 2;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    output.error(`${redact(message)}\n`);
    return 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const exitCode = await runTudorPiCli(process.argv.slice(2));
  process.exit(exitCode);
}
