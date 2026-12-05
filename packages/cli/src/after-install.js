// Run as the last install step: say whether new terminals will find `jamesos`, and if not, how to fix that.
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { delimiter, join } from 'node:path';

const windows = process.platform === 'win32';
const prefix = execFileSync('npm', ['prefix', '-g'], { encoding: 'utf8', shell: windows }).trim();
const bin = windows ? prefix : join(prefix, 'bin');

const real = (dir) => { try { return realpathSync(dir); } catch { return dir; } };
const onPath = (process.env.PATH ?? '').split(delimiter).filter(Boolean).map(real).includes(real(bin));

if (onPath) {
  console.log(`jamesos is installed in ${bin}, which is on your PATH. Run: jamesos summary`);
} else if (windows) {
  console.log(`jamesos is installed in ${bin}, which is not on your PATH.`);
  console.log('Add that folder to your user PATH in the system environment variables, then open a new terminal.');
} else {
  const shell = process.env.SHELL ?? '';
  const profile = shell.endsWith('zsh') ? '~/.zshrc'
    : shell.endsWith('bash') ? (process.platform === 'darwin' ? '~/.bash_profile' : '~/.bashrc')
    : '~/.profile';
  console.log(`jamesos is installed in ${bin}, which is not on your PATH.`);
  console.log('To load it in every session, run this, then open a new terminal:');
  console.log(`\n  echo 'export PATH="${bin}:$PATH"' >> ${profile}\n`);
}
