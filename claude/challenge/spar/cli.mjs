// Prompts can exceed the OS argument limit. Keep them on stdin and raw CLI diagnostics off disk.
import { spawn } from 'node:child_process';

export function runCli(command, args, cwd, prompt, timeout) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.BRAINTRUST_API_KEY;
    const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '', expired = false;
    child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { err = (err + chunk).slice(-2000); });
    const timer = setTimeout(() => { expired = true; child.kill('SIGKILL'); }, timeout);
    child.stdin.on('error', () => {}); // A CLI can reject its options before reading stdin.
    child.stdin.end(prompt);
    child.once('error', error => { clearTimeout(timer); reject(new Error(command + ' could not start (' + error.code + ')')); });
    child.once('close', code => { clearTimeout(timer); resolve({ out, err, code, expired }); });
  });
}
