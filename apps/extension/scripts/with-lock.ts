import { spawn } from 'node:child_process';
import { acquireHeavyLock } from '@workdesk/shared/heavy-lock';

/** Запускает команду под общим замком на тяжёлые шаги: `tsx scripts/with-lock.ts <команда> [аргументы]`. */
const [command, ...args] = process.argv.slice(2);
if (!command) throw new Error('a command is required');

const lock = await acquireHeavyLock({ label: command });
const child = spawn(command, args, { stdio: 'inherit' });
const forward = (signal: NodeJS.Signals) => () => child.kill(signal);
process.on('SIGINT', forward('SIGINT'));
process.on('SIGTERM', forward('SIGTERM'));
child.on('exit', (code, signal) => {
  lock.release();
  process.exit(code ?? (signal ? 1 : 0));
});
