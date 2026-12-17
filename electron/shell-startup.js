const fs = require('fs');
const os = require('os');
const path = require('path');

const quote = value => "'" + value.replace(/'/g, "'\\''") + "'";

// Windows has no /proc, so PowerShell reports its cwd after each prompt. Inline because
// execution policy can block script files; profiles still load, and the wrapped prompt runs first so themes see $?.
const POWERSHELL_CWD_HOOK = "$__tvPrompt=$function:prompt;function global:prompt{$p=& $__tvPrompt;"
  + "[Console]::Write([char]27+']7;file:///'+[uri]::EscapeDataString((Get-Location -PSProvider FileSystem).ProviderPath)+[char]7+[char]27+']133;A'+[char]7);$p}";

// WSL shells report a Windows path, so a new tab in any shell can start there: wsl.exe maps it back to Linux.
const WSL_CWD_REPORT = [
  '  local dir',
  '  dir="$(wslpath -w "$PWD" 2>/dev/null)" && printf "\\e]7;file:///%s\\a" "${dir//\\%/%25}"',
];
// A plain WSL tab is a login shell, so this one reads the same files. Bash ignores --rcfile in a login shell.
const WSL_BASH_LOGIN = [
  '[ ! -r /etc/profile ] || source /etc/profile',
  'if [ -r ~/.bash_profile ]; then source ~/.bash_profile; elif [ -r ~/.bash_login ]; then source ~/.bash_login; elif [ -r ~/.profile ]; then source ~/.profile; fi',
];
// If the hook files can't be read from Linux, or the shell has no hook, it still opens without one.
const WSL_START = 'shell=$(getent passwd "$(id -un)" | cut -d: -f7); [ -r "$TV_WSL_DIR/bashrc" ] && case "$shell" in '
  + '*/zsh) export ZDOTDIR="$TV_WSL_DIR"; exec "$shell" -l;; */bash) exec "$shell" --rcfile "$TV_WSL_DIR/bashrc";; esac; exec "${shell:-/bin/sh}" -l';

function writeBashRc(dir, startup, cwdReport) {
  const rc = path.join(dir, 'bashrc');
  fs.writeFileSync(rc, [
    ...startup,
    '__terminal_vibe_cwd() {',
    ...cwdReport,
    '  printf "\\e]133;A\\a"',
    '}',
    // Preserve both scalar and array PROMPT_COMMAND configurations.
    'if [[ $(declare -p PROMPT_COMMAND 2>/dev/null) == "declare -a "* ]]; then',
    '  PROMPT_COMMAND=(__terminal_vibe_cwd "${PROMPT_COMMAND[@]}")',
    'else',
    '  PROMPT_COMMAND="__terminal_vibe_cwd${PROMPT_COMMAND:+;$PROMPT_COMMAND}"',
    'fi', '',
  ].join('\n'), { mode: 0o600 });
  return rc;
}

// Every tab used to rewrite byte-identical hook files (a fresh dir + 1-4 sync writes per
// tab; measured ~7ms per zsh tab on Windows). The contents depend only on the shell kind
// — except a native zsh tab's .zshenv, which embeds that tab's own dir — so masters are
// built once per process and each tab hardlinks them (a shell never writes its rc files;
// compinit's dump is a new file in the tab's own dir). Any link failure falls back to
// writing that one file, exactly as before. Masters intentionally outlive their tabs.
const _templates = new Map(); // kind -> dir
function templateDir(kind, build) {
  let dir = _templates.get(kind);
  if (dir) return dir;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), `tv-tpl-${kind}-`));
  try { build(dir); } catch (err) { fs.rmSync(dir, { recursive: true, force: true }); throw err; }
  _templates.set(kind, dir);
  return dir;
}
function materialize(tplDir, dir, name, writeOne) {
  try { fs.linkSync(path.join(tplDir, name), path.join(dir, name)); }
  catch { writeOne(); }
}

// Zsh uses ZDOTDIR for both startup files and completion caches. Restore
// the user's directory before sourcing their files, or Oh My Zsh rebuilds
// a fresh completion dump for every tab. Forward .zshenv too, including any
// ZDOTDIR changes it makes, and .zprofile for login shells, then route only
// .zshrc through our wrapper.
const zshEnvText = (env, rcDir) => [
  env.ZDOTDIR === undefined ? 'unset ZDOTDIR' : `export ZDOTDIR=${quote(env.ZDOTDIR)}`,
  '[[ ! -r ${ZDOTDIR:-$HOME}/.zshenv ]] || source "${ZDOTDIR:-$HOME}/.zshenv"',
  'typeset -g __terminal_vibe_zdotdir_set=${+ZDOTDIR}',
  'typeset -g __terminal_vibe_zdotdir=${ZDOTDIR-}',
  // Ubuntu's /etc/zsh/zshrc runs compinit while ZDOTDIR is still ours. Without this it finds no
  // completion dump and rebuilds one for every tab, which takes seconds on /mnt/c.
  // shortcut: only the first compinit is redirected, so one in .zshenv or .zprofile leaves Ubuntu's slow. Keep the stub after its first call if that shows up.
  'compinit() { unfunction compinit; autoload -Uz compinit; local ZDOTDIR=$__terminal_vibe_zdotdir; compinit "$@" }',
  `export ZDOTDIR=${rcDir}`, '',
].join('\n');
const ZSH_PROFILE_TEXT = '[[ ! -r ${__terminal_vibe_zdotdir:-$HOME}/.zprofile ]] || source "${__terminal_vibe_zdotdir:-$HOME}/.zprofile"\n';
const zshRcText = cwdReport => [
  'if (( __terminal_vibe_zdotdir_set )); then',
  '  export ZDOTDIR=$__terminal_vibe_zdotdir',
  'else',
  '  unset ZDOTDIR',
  'fi',
  '[[ $functions[compinit] != *__terminal_vibe_zdotdir* ]] || { unfunction compinit; autoload -Uz compinit }',
  'unset __terminal_vibe_zdotdir_set __terminal_vibe_zdotdir',
  '[[ ! -r ${ZDOTDIR:-$HOME}/.zshrc ]] || source "${ZDOTDIR:-$HOME}/.zshrc"',
  '__terminal_vibe_cwd() {',
  ...cwdReport,
  '  printf "\\e]133;A\\a"',
  '}',
  'precmd_functions+=(__terminal_vibe_cwd)', '',
].join('\n');
const writeFile600 = (file, text) => fs.writeFileSync(file, text, { mode: 0o600 });
function writeZshEnvFile(dir, env, rcDir) { writeFile600(path.join(dir, '.zshenv'), zshEnvText(env, rcDir)); }
function writeZshProfileFile(dir) { writeFile600(path.join(dir, '.zprofile'), ZSH_PROFILE_TEXT); }
function writeZshRcFile(dir, cwdReport) { writeFile600(path.join(dir, '.zshrc'), zshRcText(cwdReport)); }
function writeZshFiles(dir, env, rcDir, cwdReport) {
  writeZshEnvFile(dir, env, rcDir);
  writeZshProfileFile(dir);
  writeZshRcFile(dir, cwdReport);
}

// Temporary integration files only; never modify the user's shell config.
function prepareShellStartup(shell, env = process.env) {
  const name = path.basename(shell).toLowerCase().replace(/\.exe$/, '');
  if (name === 'powershell' || name === 'pwsh') {
    return { args: ['-NoExit', '-Command', POWERSHELL_CWD_HOOK], env: {}, tmpDir: null };
  }
  if (name === 'cmd') {
    // shortcut: $P isn't URI-encoded, so a folder name containing % stops updating the cwd. Encoding needs a real hook.
    return { args: [], env: { PROMPT: `$e]7;file:///$P$e\\$e]133;A$e\\${env.PROMPT || '$P$G'}` }, tmpDir: null };
  }
  if (name !== 'bash' && name !== 'zsh' && name !== 'wsl') return { args: [], env: {}, tmpDir: null };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `tv-${name}-`));
  try {
    if (name === 'wsl') {
      const tpl = templateDir('wsl', d => {
        writeBashRc(d, WSL_BASH_LOGIN, WSL_CWD_REPORT);
        writeZshFiles(d, {}, '"$TV_WSL_DIR"', WSL_CWD_REPORT);
      });
      materialize(tpl, tmpDir, 'bashrc', () => writeBashRc(tmpDir, WSL_BASH_LOGIN, WSL_CWD_REPORT));
      materialize(tpl, tmpDir, '.zshenv', () => writeZshEnvFile(tmpDir, {}, '"$TV_WSL_DIR"'));
      materialize(tpl, tmpDir, '.zprofile', () => writeZshProfileFile(tmpDir));
      materialize(tpl, tmpDir, '.zshrc', () => writeZshRcFile(tmpDir, WSL_CWD_REPORT));
      const WSLENV = [env.WSLENV, 'TV_WSL_DIR/p'].filter(Boolean).join(':');
      return { args: ['-e', 'sh', '-c', WSL_START], env: { TV_WSL_DIR: tmpDir, WSLENV }, tmpDir };
    }
    if (name === 'bash') {
      const gitBash = process.platform === 'win32';
      const startup = [
        // Git Bash gets its PATH and prompt from the login profile.
        ...(gitBash ? ['source /etc/profile'] : []),
        '# Interactive tabs load bashrc once; login profiles may source it again.',
        '[ ! -r ~/.bashrc ] || source ~/.bashrc',
      ];
      // Paths like /tmp only exist inside Git Bash, so it reports the Windows path.
      const cwdReport = [
        `  local dir="${gitBash ? '/$(pwd -W)' : '$PWD'}"`,
        '  printf "\\e]7;file://%s%s\\a" "${HOSTNAME:-localhost}" "${dir// /%20}"',
      ];
      const tpl = templateDir('bash', d => writeBashRc(d, startup, cwdReport));
      materialize(tpl, tmpDir, 'bashrc', () => writeBashRc(tmpDir, startup, cwdReport));
      return { args: ['--rcfile', path.join(tmpDir, 'bashrc')], env: {}, tmpDir };
    }

    const zshReport = ['  printf "\\e]7;file://${HOST:-localhost}${PWD}\\a"'];
    const zshTpl = templateDir('zsh', d => { writeZshProfileFile(d); writeZshRcFile(d, zshReport); });
    // .zshenv embeds this tab's own dir, so it alone is written per tab; the rest link.
    writeZshEnvFile(tmpDir, env, quote(tmpDir));
    materialize(zshTpl, tmpDir, '.zprofile', () => writeZshProfileFile(tmpDir));
    materialize(zshTpl, tmpDir, '.zshrc', () => writeZshRcFile(tmpDir, zshReport));
    // Match desktop tabs: an interactive shell, without login profile work.
    return { args: [], env: { ZDOTDIR: tmpDir }, tmpDir };
  } catch (error) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw error;
  }
}

module.exports = { prepareShellStartup };
