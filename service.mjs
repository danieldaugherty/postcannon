import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const serviceName = 'local.postcannon.studio';

export function configuration({ label=serviceName, root=here, logs=join(homedir(), 'Library','Logs','PostCannon'), env={} } = {}) {
  return {
    Label:label,
    WorkingDirectory:root,
    ProgramArguments:['/bin/sh',join(root,'node-runtime'),'--env-file-if-exists=.env',join(root,'server.mjs')],
    EnvironmentVariables:{
      PATH:'/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
      ...env,
    },
    RunAtLoad:true, KeepAlive:{SuccessfulExit:false}, ThrottleInterval:15,
    ProcessType:'Background', Nice:5, Umask:63,
    StandardOutPath:join(logs,'app.log'), StandardErrorPath:join(logs,'error.log'),
  };
}
export function plist(config) {
  const res = spawnSync('/usr/bin/plutil', ['-convert','xml1','-o','-','-'], {
    input:JSON.stringify(config), encoding:'utf8',
  });
  if (res.status !== 0) throw new Error('Could not build the launch agent. ' + (res.stderr || res.stdout));
  return res.stdout;
}
export function launch(...args) {
  return spawnSync('/bin/launchctl', args, {encoding:'utf8', timeout:15000});
}
export function domain() {
  return 'gui/' + process.getuid();
}

export function manage(action) {
  if (process.platform !== 'darwin') throw new Error('Login service management is available on macOS.');
  if (!['install','restart','status','remove'].includes(action)) throw new Error('Use npm run service -- install|status|restart|remove');
  const config = configuration();
  const file = join(homedir(),'Library','LaunchAgents',serviceName + '.plist');
  const service = domain() + '/' + serviceName;
  const loaded = launch('print',service);
  const xml = plist(config);
  if (action === 'status') {
    if (loaded.status !== 0) return 'PostCannon login service is not loaded.';
    const status = loaded.stdout.match(/^\s*state = (.+)$/m)?.[1] ?? 'loaded';
    const pid = loaded.stdout.match(/^\s*pid = (\d+)$/m)?.[1];
    return 'PostCannon login service is ' + status + (pid ? ' (PID ' + pid + ')' : '') + '.';
  }
  if (existsSync(file) && !readFileSync(file,'utf8').includes('<string>' + serviceName + '</string>')) {
    throw new Error('A different file owns the PostCannon service path. Check ' + file);
  }
  if (action === 'restart') {
    if (loaded.status !== 0) throw new Error('Install the PostCannon service before restarting it.');
    const restart = launch('kickstart','-k',service);
    if (restart.status !== 0) throw new Error(restart.stderr);
    return 'Restarted PostCannon.';
  }
  if (loaded.status === 0) {
    const stop = launch('bootout',service);
    if (stop.status !== 0) throw new Error(stop.stderr);
  }
  if (action === 'remove') {
    if (existsSync(file)) unlinkSync(file);
    return 'Removed login startup. Your local data stays in place.';
  }
  mkdirSync(dirname(file),{recursive:true,mode:0o700});
  mkdirSync(dirname(config.StandardErrorPath),{recursive:true,mode:0o700});
  writeFileSync(file + '.tmp',xml,{mode:0o600});
  renameSync(file + '.tmp',file);
  const result = launch('bootstrap',domain(),file);
  if (result.status !== 0) throw new Error(result.stderr);
  return 'PostCannon will start when you log in to macOS. Check npm run service -- status.';
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(manage(process.argv[2] ?? 'status')); }
  catch (error) { console.error(error.message); process.exitCode=1; }
}
