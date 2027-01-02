const { execFile } = require('node:child_process');
const { isIP } = require('node:net');
const path = require('node:path');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function commands() {
  if (process.platform === 'win32') {
    return [
      path.join(
        process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files',
        'Tailscale',
        'tailscale.exe',
      ),
      'tailscale.exe',
    ];
  }
  if (process.platform === 'darwin') {
    return [
      'tailscale',
      '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
      '/opt/homebrew/bin/tailscale',
      '/usr/local/bin/tailscale',
    ];
  }
  return ['tailscale'];
}

function read(command, args) {
  return exec(command, args, { timeout: 4000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
}

function tailnetAddress(self) {
  const dnsName = typeof self?.DNSName === 'string' ? self.DNSName.replace(/\.$/, '') : '';
  if (/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}ts\.net$/i.test(dnsName)) return dnsName;
  const ips = Array.isArray(self?.TailscaleIPs) ? self.TailscaleIPs : [];
  for (const ip of ips) {
    if (typeof ip !== 'string') continue;
    if (isIP(ip) === 4 && /^100\.(?:6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./.test(ip)) return ip;
    if (isIP(ip) === 6 && /^fd7a:115c:a1e0:/i.test(ip)) return `[${ip}]`;
  }
  return null;
}

const unclear = () => ({
  status: 'ambiguous',
  message:
    'DROIDEX could not verify the Tailscale Serve rules. Check “tailscale serve status --json” and try again.',
});

function parseServeRoute(config, address, listenHost, listenPort) {
  const target = `${listenHost === '::1' ? '[::1]' : listenHost}:${listenPort}`;
  if (!isRecord(config) || (config.Foreground !== undefined && !isRecord(config.Foreground))) {
    return unclear();
  }
  const configs = [config, ...Object.values(config.Foreground ?? {})];
  const ports = [];
  const webPorts = new Set();
  for (const layer of configs) {
    if (
      !isRecord(layer) ||
      Object.keys(layer).some(
        (key) => !['TCP', 'Web', 'AllowFunnel', 'Services', 'Foreground'].includes(key),
      ) ||
      (layer !== config && layer.Foreground !== undefined) ||
      ['TCP', 'Web', 'AllowFunnel', 'Services'].some(
        (key) => layer[key] !== undefined && !isRecord(layer[key]),
      )
    )
      return unclear();

    const funnel = Object.values(layer.AllowFunnel ?? {});
    if (funnel.includes(true)) {
      return {
        status: 'funnel',
        message: 'Tailscale Funnel is on. Turn it off before creating a private invite.',
      };
    }
    if (funnel.some((flag) => flag !== false)) return unclear();

    for (const [port, rule] of Object.entries(layer.TCP ?? {})) {
      const number = Number(port);
      if (
        String(number) !== port ||
        !Number.isInteger(number) ||
        number < 1 ||
        number > 65535 ||
        !isRecord(rule)
      ) {
        return unclear();
      }
      ports.push({ port: number, rule });
    }
    for (const hostPort of Object.keys(layer.Web ?? {})) {
      const port = /:(\d+)$/.exec(hostPort)?.[1];
      if (!port) return unclear();
      webPorts.add(Number(port));
    }
  }

  const matches = ports.filter(({ rule }) => rule.TCPForward === target);
  if (matches.length > 1) return unclear();
  if (matches.length === 1) {
    const [{ port, rule }] = matches;
    if (ports.filter((entry) => entry.port === port).length > 1 || webPorts.has(port))
      return unclear();
    if (Object.keys(rule).length === 1) return { status: 'ready', address, port, target };
    return {
      status: 'wrong_target',
      message: `Serve must forward raw TCP to ${target}, without TLS termination or a PROXY header.`,
    };
  }
  if (ports.length || webPorts.size) {
    return {
      status: 'wrong_target',
      message: `No Serve rule forwards raw TCP to DROIDEX at ${target}. Check the Serve target and try again.`,
    };
  }
  return {
    status: 'missing',
    message: `Set up a Tailscale Serve TCP route to ${target}, then check again.`,
  };
}

async function readComputerRemoteTailscale(listener, run = read) {
  let command;
  let status;
  for (const candidate of commands()) {
    try {
      const { stdout } = await run(candidate, ['status', '--json']);
      command = candidate;
      status = JSON.parse(stdout);
      break;
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      return {
        status: 'unavailable',
        message: 'Open Tailscale and check that its service is running.',
      };
    }
  }
  if (!command)
    return { status: 'missing', message: 'Install Tailscale on this computer, then check again.' };
  if (status?.BackendState === 'NeedsLogin' || status?.BackendState === 'NeedsMachineAuth') {
    return {
      status: 'signed_out',
      message: 'Sign in to Tailscale and make sure this computer is authorized.',
    };
  }
  const address = tailnetAddress(status?.Self);
  if (status?.BackendState !== 'Running' || !address) {
    return {
      status: 'unavailable',
      message: 'Connect Tailscale on this computer, then check again.',
    };
  }
  const { listenPort, listenHost } = listener;
  if (!listenPort) return { status: 'connected', address, route: { status: 'off' } };

  let route;
  try {
    const { stdout } = await run(command, ['serve', 'status', '--json']);
    const config = stdout.trim() === 'No serve config' ? {} : (JSON.parse(stdout) ?? {});
    route = parseServeRoute(config, address, listenHost, listenPort);
  } catch {
    route = unclear();
  }
  return { status: 'connected', address, route };
}

module.exports = { readComputerRemoteTailscale };
