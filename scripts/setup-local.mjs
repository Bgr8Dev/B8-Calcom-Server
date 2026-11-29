#!/usr/bin/env node
/**
 * Create gitignored local files from committed templates.
 *
 * Usage:
 *   pnpm run setup
 *   pnpm run setup -- --force
 *   pnpm run setup -- --skip-install
 *   pnpm run setup -- --dry-run
 *
 * `pnpm setup` (without `run`) is a pnpm builtin and will not run this script.
 * The script never prints secret values — only file names and key names.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

/** @typedef {{ example: string, target: string, label?: string }} SetupFile */

/**
 * Per-repo file map and optional extra steps. Keep templates free of real secrets.
 * @type {{ files: SetupFile[], install: "pnpm" | "npm" | "none", flutterPubGet?: boolean, terraformInit?: boolean, androidLocalProperties?: boolean, title: string }}
 */
export const config = {
  title: "B8-Calcom-Server — local setup",
  files: [
    { example: ".env.example", target: ".env", label: "Firebase Admin and port" },
  ],
  install: "npm",

};

function log(message) {
  process.stdout.write(`${message}\n`);
}

function warn(message) {
  process.stderr.write(`${message}\n`);
}

function flagEnabled(name) {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") && name === "help") return true;
  if (argv.includes(`--${name}`)) return true;
  // npm on Windows may turn `--flag` into npm_config_* instead of argv.
  const key = `npm_config_${name.replace(/-/g, "_")}`;
  const value = process.env[key];
  return value === "true" || value === "1" || value === "";
}

function flags() {
  return {
    force: flagEnabled("force"),
    skipInstall: flagEnabled("skip-install"),
    dryRun: flagEnabled("dry-run"),
    help: flagEnabled("help"),
  };
}

function help(command) {
  log(`
${config.title}

Create gitignored local files from committed templates. Existing files are
left alone unless you pass --force, which backs them up first.

Usage:
  ${command}
  ${command} -- --force
  ${command} -- --skip-install
  ${command} -- --dry-run

Options:
  --force          Overwrite existing files after writing a .bak copy
  --skip-install   Skip dependency install (and Flutter / Terraform extras)
  --dry-run        Print actions without writing files
  --help           Show this help

Never commit the generated files. Never paste secrets into chat.
`);
}

function resolveCommand() {
  if (config.install === "npm") return "npm run setup";
  if (config.install === "none") return "npm run setup";
  return "pnpm run setup";
}

function exists(rel) {
  return fs.existsSync(path.join(ROOT, rel));
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function write(rel, contents) {
  const full = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, contents);
}

function copyFile(fromRel, toRel) {
  const from = path.join(ROOT, fromRel);
  const to = path.join(ROOT, toRel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function backupPath(rel) {
  const stamped = `${rel}.bak`;
  if (!exists(stamped)) return stamped;
  const time = new Date().toISOString().replace(/[:.]/g, "-");
  return `${rel}.bak-${time}`;
}

const PLACEHOLDER_RE =
  /change[_-]?me|replace-with|your-[a-z]|\/absolute\/path\/to\/|ep-xxx\b|user:password@|@example\.com|placeholder|changeme|<[^>]+>|0{6,}/i;

function isPlaceholder(value) {
  const trimmed = value.trim().replace(/^["']|["']$/g, "");
  if (trimmed === "") return true;
  return PLACEHOLDER_RE.test(trimmed);
}

function isOptionalComment(comment) {
  return /optional|leave empty|leave this unset|not required/i.test(comment);
}

/**
 * Parse dotenv / wrangler .dev.vars / key.properties style files.
 * Returns key names only for values that still need filling.
 */
function envKeysNeedingValues(contents) {
  /** @type {{ key: string, optional: boolean }[]} */
  const needed = [];
  let pendingComment = "";

  for (const raw of contents.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") {
      pendingComment = "";
      continue;
    }
    if (line.startsWith("#")) {
      pendingComment = `${pendingComment} ${line.slice(1)}`.trim();
      continue;
    }
    const match = raw.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match) {
      pendingComment = "";
      continue;
    }
    let value = match[2];
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (isPlaceholder(value)) {
      needed.push({ key: match[1], optional: isOptionalComment(pendingComment) });
    }
    pendingComment = "";
  }
  return needed;
}

/**
 * Parse terraform.tfvars / backend.hcl assignments (including simple lists).
 */
function tfKeysNeedingValues(contents) {
  /** @type {{ key: string, optional: boolean }[]} */
  const needed = [];
  let pendingComment = "";
  const lines = contents.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const line = raw.trim();
    if (line === "") {
      pendingComment = "";
      continue;
    }
    if (line.startsWith("#")) {
      pendingComment = `${pendingComment} ${line.slice(1)}`.trim();
      continue;
    }
    const match = raw.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if (value.startsWith("[") && !value.includes("]")) {
      let block = value;
      while (i + 1 < lines.length && !block.includes("]")) {
        i += 1;
        block += ` ${lines[i].trim()}`;
      }
      value = block;
    }
    if (isPlaceholder(value)) {
      needed.push({ key: match[1], optional: isOptionalComment(pendingComment) });
    }
    pendingComment = "";
  }
  return needed;
}

function fileLooksLikePlaceholder(contents) {
  return /placeholder|change[_-]?me|TODO\(|your-|example\.com|0{6,}/i.test(contents);
}

function inspectFile(rel) {
  if (!exists(rel)) return { missing: true, required: [], optional: [] };
  const contents = read(rel);
  const lower = rel.replace(/\\/g, "/").toLowerCase();
  let entries = [];
  if (
    lower.endsWith(".tfvars") ||
    lower.endsWith(".hcl") ||
    lower.endsWith(".tfvars.json")
  ) {
    entries = tfKeysNeedingValues(contents);
  } else if (
    lower.endsWith(".json") ||
    lower.endsWith(".plist") ||
    lower.endsWith(".properties")
  ) {
    if (lower.endsWith(".properties")) {
      entries = envKeysNeedingValues(contents);
    } else if (fileLooksLikePlaceholder(contents)) {
      return {
        missing: false,
        required: [{ key: `(replace placeholder values in ${rel})`, optional: false }],
        optional: [],
      };
    }
  } else {
    entries = envKeysNeedingValues(contents);
  }
  return {
    missing: false,
    required: entries.filter((e) => !e.optional),
    optional: entries.filter((e) => e.optional),
  };
}

function which(cmd) {
  const probe = process.platform === "win32" ? "where" : "which";
  const result = spawnSync(probe, [cmd], { encoding: "utf8" });
  if (result.status !== 0) return null;
  const first = (result.stdout || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean);
  return first || null;
}

function resolveTerraform() {
  const fromPath = which("terraform");
  if (fromPath) return fromPath;
  const candidates = [
    "C:\\tools\\terraform\\terraform.exe",
    path.join(os.homedir(), "tools", "terraform", "terraform.exe"),
    path.join(os.homedir(), "bin", "terraform"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function run(command, args, { optional = false } = {}) {
  log(`  → ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    const message = `${command} exited with code ${result.status ?? "unknown"}`;
    if (optional) {
      warn(`  ⚠  ${message} (continuing)`);
      return false;
    }
    throw new Error(message);
  }
  return true;
}

function writeAndroidLocalProperties(dryRun) {
  const target = "android/local.properties";
  const sdk =
    process.env.ANDROID_SDK_ROOT ||
    process.env.ANDROID_HOME ||
    (process.platform === "win32"
      ? path.join(process.env.LOCALAPPDATA || "", "Android", "Sdk")
      : process.platform === "darwin"
        ? path.join(os.homedir(), "Library", "Android", "sdk")
        : path.join(os.homedir(), "Android", "Sdk"));

  if (!sdk || !fs.existsSync(sdk)) {
    log(
      `  ○  ${target} — Android SDK not found. Flutter creates this file on first build, or set ANDROID_HOME.`,
    );
    return;
  }

  const escaped = sdk.replace(/\\/g, "\\\\");
  const body = `# Generated by setup. Machine-specific, gitignored.\nsdk.dir=${escaped}\n`;
  if (exists(target)) {
    log(`  ○  ${target} — already exists`);
    return;
  }
  if (dryRun) {
    log(`  →  Would create ${target} from the local Android SDK path`);
    return;
  }
  write(target, body);
  log(`  ✓  ${target} — wrote sdk.dir (path not printed)`);
}

function installDependencies(kind, dryRun) {
  if (kind === "none") return;
  const command = kind === "npm" ? "npm" : "pnpm";
  const args = ["install"];
  if (dryRun) {
    log(`  → Would run: ${command} ${args.join(" ")}`);
    return;
  }
  if (!which(command)) {
    warn(`  ⚠  ${command} not found on PATH — skip install, then run it yourself.`);
    return;
  }
  run(command, args);
}

function flutterPubGet(dryRun) {
  if (dryRun) {
    log("  → Would run: flutter pub get");
    return;
  }
  if (!which("flutter")) {
    warn("  ⚠  flutter not found on PATH — skip pub get.");
    return;
  }
  run("flutter", ["pub", "get"], { optional: true });
}

function terraformInit(dryRun) {
  const bin = resolveTerraform();
  if (dryRun) {
    log("  → Would run: terraform -chdir=terraform init -backend=false -input=false");
    return;
  }
  if (!bin) {
    warn(
      "  ⚠  terraform not found. Install it (or add C:\\tools\\terraform to PATH), then run: terraform -chdir=terraform init -backend=false",
    );
    return;
  }
  run(bin, ["-chdir=terraform", "init", "-backend=false", "-input=false"], {
    optional: true,
  });
}

function setupFiles({ force, dryRun }) {
  let created = 0;
  let skipped = 0;
  let backedUp = 0;
  let missingExample = 0;

  log("\n📁 Environment and local config files\n");

  if (!config.files.length) {
    log("  ○  No gitignored templates to copy in this repo.");
    return { created, skipped, backedUp, missingExample };
  }

  for (const entry of config.files) {
    const { example, target, label } = entry;
    if (!exists(example)) {
      warn(`  ⚠  Missing example: ${example}`);
      missingExample += 1;
      continue;
    }

    const targetExists = exists(target);
    const suffix = label ? ` (${label})` : "";

    if (targetExists && !force) {
      log(`  ○  ${target} — already exists (use --force to overwrite)`);
      skipped += 1;
      continue;
    }

    if (dryRun) {
      if (targetExists) log(`  →  Would back up ${target} and overwrite it ← ${example}`);
      else log(`  →  Would create ${target} ← ${example}${suffix}`);
      created += 1;
      continue;
    }

    if (targetExists) {
      const bak = backupPath(target);
      copyFile(target, bak);
      log(`  ↩  ${target} — backed up to ${bak}`);
      backedUp += 1;
    }

    copyFile(example, target);
    log(`  ✓  ${target} ← ${example}${suffix}`);
    created += 1;
  }

  if (config.androidLocalProperties) {
    writeAndroidLocalProperties(dryRun);
  }

  log(
    `\nDone: ${created} file(s) ${dryRun ? "would be " : ""}created, ${skipped} skipped, ${backedUp} backed up.`,
  );
  if (missingExample) {
    warn(`${missingExample} example file(s) missing — check the checkout is complete.`);
  }
  return { created, skipped, backedUp, missingExample };
}

function reportUnfilled() {
  log("\n🔐 Values still to fill in (key names only — values are never printed)\n");
  let requiredCount = 0;
  let optionalCount = 0;

  const targets = config.files.map((f) => f.target);
  if (config.androidLocalProperties) targets.push("android/local.properties");

  for (const target of targets) {
    const result = inspectFile(target);
    if (result.missing) {
      log(`  ○  ${target} — not created yet`);
      continue;
    }
    if (result.required.length === 0 && result.optional.length === 0) {
      log(`  ✓  ${target} — no placeholder or empty keys detected`);
      continue;
    }
    if (result.required.length) {
      log(`  !  ${target} — fill: ${result.required.map((e) => e.key).join(", ")}`);
      requiredCount += result.required.length;
    }
    if (result.optional.length) {
      log(`  ·  ${target} — optional still empty: ${result.optional.map((e) => e.key).join(", ")}`);
      optionalCount += result.optional.length;
    }
  }

  if (requiredCount === 0 && optionalCount === 0) {
    log("\nAll created files look filled, or only have local defaults.");
  } else {
    log(
      `\n${requiredCount} key(s) still need a real value. ${optionalCount} optional key(s) are empty.`,
    );
  }
}

function main() {
  const opts = flags();
  const command = resolveCommand();

  if (opts.help) {
    help(command);
    return 0;
  }

  log("");
  log(`=== ${config.title} ===`);
  log(`Command: ${command}`);
  if (config.install === "pnpm") {
    log("Use `pnpm run setup`, not `pnpm setup` (that one is a pnpm builtin).");
  }
  if (opts.dryRun) log("Dry run — no files will be written.");

  const result = setupFiles(opts);

  if (!opts.skipInstall) {
    log("\n📦 Dependencies and tool setup\n");
    installDependencies(config.install, opts.dryRun);
    if (config.flutterPubGet) flutterPubGet(opts.dryRun);
    if (config.terraformInit) terraformInit(opts.dryRun);
  } else {
    log("\n📦 Dependencies and tool setup skipped");
  }

  reportUnfilled();

  log("\nNext:");
  log(`  1. Fill the keys listed above in the gitignored files (never commit them).`);
  log(`  2. Re-run \`${command}\` after a pull if new example keys appear.`);
  log(`  3. \`${command} -- --force\` overwrites, after writing a .bak copy.`);
  log("");

  return result.missingExample > 0 ? 1 : 0;
}

const invokedDirectly =
  process.argv[1] &&
  path.normalize(fileURLToPath(import.meta.url)) === path.normalize(path.resolve(process.argv[1]));

if (invokedDirectly) {
  try {
    process.exit(main() ?? 0);
  } catch (error) {
    warn(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
