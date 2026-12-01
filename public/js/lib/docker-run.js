/* Reads a `docker run` command line and rebuilds the equivalent compose file.

   Everything here is lexical: the command is never evaluated, never run, and
   nothing is fetched. `$(…)`, backticks and `$VAR` are copied verbatim and
   reported. The lexer is shared with the curl tool (`shell-lex.js`): a single
   bounded loop, no recursion, and every limit in `LIMITS` refuses cleanly
   instead of freezing the tab.

   Messages follow the language: notes are returned as `{ key, params }` and
   translated by the caller, so the same parse renders in English and in French
   without being redone. */

import { t } from '../i18n.js';
import { lex } from './shell-lex.js';

export const LIMITS = {
  input: 32 * 1024,   // a command line, not a payload dump
  tokens: 2048,
  entries: 256,       // per list: ports, volumes, environment…
  depth: 8,           // the emitter never walks deeper than this
};

const fail = (code, params) => { const e = new Error(t(`docker.err.${code}`, params)); e.code = code; throw e; };

/** Splits a `docker run` command into words. Exported for the tests. */
export function tokenize(input) {
  return lex(input, { maxInput: LIMITS.input, maxTokens: LIMITS.tokens, fail });
}

/* ------------------------------- Option table ------------------------------ */

/* `arg: true` means the option consumes the next word. Anything absent from
   this table is reported as unknown rather than silently dropped.
   `key` names the compose field when the mapping is a plain one-to-one. */
const OPTIONS = [
  // Repeatable, list-valued
  { long: 'publish', short: 'p', arg: true, list: 'ports' },
  { long: 'volume', short: 'v', arg: true, list: 'volumes' },
  { long: 'mount', arg: true, list: 'mounts' },
  { long: 'env', short: 'e', arg: true, list: 'environment' },
  { long: 'env-file', arg: true, list: 'env_file' },
  { long: 'label', short: 'l', arg: true, list: 'labels' },
  { long: 'cap-add', arg: true, list: 'cap_add' },
  { long: 'cap-drop', arg: true, list: 'cap_drop' },
  { long: 'device', arg: true, list: 'devices' },
  { long: 'add-host', arg: true, list: 'extra_hosts' },
  { long: 'dns', arg: true, list: 'dns' },
  { long: 'dns-search', arg: true, list: 'dns_search' },
  { long: 'expose', arg: true, list: 'expose' },
  { long: 'group-add', arg: true, list: 'group_add' },
  { long: 'security-opt', arg: true, list: 'security_opt' },
  { long: 'sysctl', arg: true, list: 'sysctls' },
  { long: 'tmpfs', arg: true, list: 'tmpfs' },
  { long: 'ulimit', arg: true, list: 'ulimits' },
  { long: 'link', arg: true, list: 'links' },
  { long: 'volumes-from', arg: true, list: 'volumes_from' },
  { long: 'storage-opt', arg: true, list: 'storage_opt' },
  { long: 'network', arg: true, list: 'networks' },
  { long: 'net', arg: true, list: 'networks' },          // the old spelling
  { long: 'network-alias', arg: true, list: 'aliases' },
  { long: 'log-opt', arg: true, list: 'log_opt' },

  // Single-valued
  { long: 'name', arg: true, key: 'container_name' },
  { long: 'restart', arg: true, key: 'restart' },
  { long: 'user', short: 'u', arg: true, key: 'user' },
  { long: 'workdir', short: 'w', arg: true, key: 'working_dir' },
  { long: 'entrypoint', arg: true, key: 'entrypoint' },
  { long: 'hostname', short: 'h', arg: true, key: 'hostname' },
  { long: 'domainname', arg: true, key: 'domainname' },
  { long: 'mac-address', arg: true, key: 'mac_address' },
  { long: 'memory', short: 'm', arg: true, key: 'mem_limit' },
  { long: 'memory-swap', arg: true, key: 'memswap_limit' },
  { long: 'memory-reservation', arg: true, key: 'mem_reservation' },
  { long: 'memory-swappiness', arg: true, key: 'mem_swappiness' },
  { long: 'cpus', arg: true, key: 'cpus' },
  { long: 'cpu-shares', short: 'c', arg: true, key: 'cpu_shares' },
  { long: 'cpuset-cpus', arg: true, key: 'cpuset' },
  { long: 'shm-size', arg: true, key: 'shm_size' },
  { long: 'ipc', arg: true, key: 'ipc' },
  { long: 'pid', arg: true, key: 'pid' },
  { long: 'uts', arg: true, key: 'uts' },
  { long: 'userns', arg: true, key: 'userns_mode' },
  { long: 'cgroup-parent', arg: true, key: 'cgroup_parent' },
  { long: 'cgroupns', arg: true, key: 'cgroup' },
  { long: 'isolation', arg: true, key: 'isolation' },
  { long: 'runtime', arg: true, key: 'runtime' },
  { long: 'platform', arg: true, key: 'platform' },
  { long: 'pull', arg: true, key: 'pull_policy' },
  { long: 'stop-signal', arg: true, key: 'stop_signal' },
  { long: 'stop-timeout', arg: true, key: 'stop_grace_period' },
  { long: 'pids-limit', arg: true, key: 'pids_limit' },
  { long: 'oom-score-adj', arg: true, key: 'oom_score_adj' },
  { long: 'log-driver', arg: true, key: 'log_driver' },

  // Healthcheck
  { long: 'health-cmd', arg: true, health: 'test' },
  { long: 'health-interval', arg: true, health: 'interval' },
  { long: 'health-timeout', arg: true, health: 'timeout' },
  { long: 'health-retries', arg: true, health: 'retries' },
  { long: 'health-start-period', arg: true, health: 'start_period' },
  { long: 'health-start-interval', arg: true, health: 'start_interval' },
  { long: 'no-healthcheck', flagKey: 'no_healthcheck' },

  // Boolean
  { long: 'privileged', flagKey: 'privileged' },
  { long: 'read-only', flagKey: 'read_only' },
  { long: 'init', flagKey: 'init' },
  { long: 'interactive', short: 'i', flagKey: 'stdin_open' },
  { long: 'tty', short: 't', flagKey: 'tty' },
  { long: 'oom-kill-disable', flagKey: 'oom_kill_disable' },

  // Read, then dropped or reported
  { long: 'detach', short: 'd' },
  { long: 'rm' },
  { long: 'publish-all', short: 'P' },
  { long: 'sig-proxy' },
  { long: 'disable-content-trust' },
  { long: 'quiet', short: 'q' },
  { long: 'attach', short: 'a', arg: true },
  { long: 'detach-keys', arg: true },
  { long: 'cidfile', arg: true },
  { long: 'gpus', arg: true },
  { long: 'label-file', arg: true },
  { long: 'volume-driver', arg: true },
  { long: 'blkio-weight', arg: true },
  { long: 'device-read-bps', arg: true },
  { long: 'device-write-bps', arg: true },
];

const BY_LONG = new Map(OPTIONS.map((o) => [o.long, o]));
const BY_SHORT = new Map(OPTIONS.filter((o) => o.short).map((o) => [o.short, o]));

/* Options that exist in `docker run` and have no field in a compose file.
   The value is the note key explaining why — never a silent drop. */
const NO_COMPOSE_EQUIVALENT = {
  rm: 'rm', 'publish-all': 'publishAll', attach: 'attach', 'detach-keys': 'detachKeys',
  cidfile: 'cidfile', gpus: 'gpus', 'label-file': 'labelFile', 'volume-driver': 'volumeDriver',
  'blkio-weight': 'blkio', 'device-read-bps': 'blkio', 'device-write-bps': 'blkio',
  'disable-content-trust': 'contentTrust', 'network-alias': 'networkAlias',
};

/* Options that only shape the docker CLI's own behaviour: dropping them is
   loss-free, `docker compose up -d` covers them. */
const COSMETIC = new Set(['detach', 'sig-proxy', 'quiet']);

/* --------------------------------- Parser -------------------------------- */

const trimTo = (s, n) => String(s).slice(0, n);

/**
 * Turns a `docker run` command into a compose model.
 * Never throws on a merely odd command: it reports. It throws only when the
 * input itself is out of bounds or holds no image at all.
 */
export function parseDockerRun(command) {
  const { tokens, seen } = tokenize(command);
  const notes = [];
  const ignored = [];
  const note = (key, params) => {
    const same = (n) => n.key === key && JSON.stringify(n.params ?? null) === JSON.stringify(params ?? null);
    if (notes.some(same)) return;
    notes.push(params ? { key, params } : { key });
  };

  if (!tokens.length) fail('empty');

  let i = 0;
  // `sudo docker run`, `docker container run`, `podman run`, or just the options.
  if (/^sudo$/i.test(tokens[i])) i++;
  if (i < tokens.length && /^(docker|podman|nerdctl)(\.exe)?$/i.test(tokens[i])) {
    i++;
    if (i < tokens.length && /^container$/i.test(tokens[i])) i++;
    if (i < tokens.length && /^(run|create)$/i.test(tokens[i])) i++;
    else note('noRun');
  } else if (/^run$/i.test(tokens[i])) {
    i++;
  } else {
    note('noDocker');
  }

  const lists = Object.create(null);      // list name → string[]
  const values = Object.create(null);     // compose key → string
  const flags = Object.create(null);      // compose key → boolean
  const health = Object.create(null);     // healthcheck field → string
  const positional = [];

  const pushList = (name, value) => {
    const arr = lists[name] || (lists[name] = []);
    if (arr.length >= LIMITS.entries) { note('tooManyEntries', { option: name, max: LIMITS.entries }); return; }
    arr.push(value);
  };

  const takeValue = (name, inline) => {
    if (inline !== null && inline !== undefined) return inline;
    if (i >= tokens.length) { note('missingValue', { option: name }); return ''; }
    return tokens[i++];
  };

  const applyOption = (spec, rawName, inline, negated) => {
    if (!spec) { note('unknownOption', { option: rawName }); return; }
    const value = spec.arg ? takeValue(rawName, inline) : null;

    if (spec.list) pushList(spec.list, value);
    else if (spec.health) health[spec.health] = value;
    else if (spec.key) values[spec.key] = value;
    else if (spec.flagKey) flags[spec.flagKey] = !negated;

    if (NO_COMPOSE_EQUIVALENT[spec.long]) {
      note(`opt.${NO_COMPOSE_EQUIVALENT[spec.long]}`, { option: `--${spec.long}` });
    } else if (COSMETIC.has(spec.long) && !ignored.includes(`--${spec.long}`)) {
      ignored.push(`--${spec.long}`);
    }
  };

  while (i < tokens.length) {
    const tok = tokens[i++];

    // The image ends the option list: everything after it is the command.
    if (positional.length) { positional.push(tok); continue; }

    if (tok === '--') { while (i < tokens.length) positional.push(tokens[i++]); break; }

    if (tok.startsWith('--') && tok.length > 2) {
      const eq = tok.indexOf('=');
      let name = eq < 0 ? tok.slice(2) : tok.slice(2, eq);
      const inline = eq < 0 ? null : tok.slice(eq + 1);
      let negated = false;
      if (!BY_LONG.has(name) && name.startsWith('no-') && BY_LONG.has(name.slice(3))) { negated = true; name = name.slice(3); }
      applyOption(BY_LONG.get(name), `--${name}`, inline, negated);
      continue;
    }

    if (tok.length > 1 && tok[0] === '-') {
      // A short cluster: `-it`, and `-p 80:80` where the value follows.
      for (let k = 1; k < tok.length; k++) {
        const letter = tok[k];
        const spec = BY_SHORT.get(letter);
        if (!spec) { note('unknownOption', { option: `-${letter}` }); continue; }
        const rest = tok.slice(k + 1);
        applyOption(spec, `-${letter}`, spec.arg && rest ? rest : null, false);
        if (spec.arg) break;
      }
      continue;
    }

    positional.push(tok);
  }

  if (seen.substitution) note('substitution');
  if (seen.expansion) note('expansion');
  if (seen.pipeline) note('pipeline');
  if (seen.unbalanced) note('unbalanced');

  const image = positional.shift();
  if (!image) fail('noImage');

  return build({ image, argv: positional, lists, values, flags, health, notes, ignored, note });
}

/* ------------------------------ Compose model ----------------------------- */

/* Networks docker names but compose expresses as a mode, not as a network. */
const NETWORK_MODES = new Set(['host', 'none', 'bridge', 'default']);

/** A service name compose accepts, derived from --name or from the image. */
export function serviceName(raw) {
  const text = String(raw ?? '').trim();
  // An image reference: drop the digest, the registry and the tag.
  const noDigest = text.split('@')[0];
  const lastSlash = noDigest.lastIndexOf('/');
  const tail = lastSlash < 0 ? noDigest : noDigest.slice(lastSlash + 1);
  const noTag = tail.split(':')[0];
  const cleaned = noTag.toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^[-._]+|[-._]+$/g, '');
  return cleaned || 'app';
}

const isHostPath = (s) => s.startsWith('/') || s.startsWith('.') || s.startsWith('~') || /^[A-Za-z]:[\\/]/.test(s);

/** Splits `-v` the way docker does, minding `C:\path` on Windows. */
function splitVolume(spec) {
  const parts = [];
  let cur = '';
  for (let k = 0; k < spec.length; k++) {
    const c = spec[k];
    // A drive letter colon is part of the path, not a separator.
    const drive = k === 1 && /[A-Za-z]/.test(spec[0]) && /[\\/]/.test(spec[2] || '');
    if (c === ':' && !drive) { parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  parts.push(cur);
  return parts;
}

/** `type=bind,source=/x,target=/y,readonly` → a long-form volume entry. */
function parseMount(spec, note) {
  const entry = Object.create(null);
  let count = 0;
  for (const piece of String(spec).split(',')) {
    if (++count > 32) { note('mountTooLong'); break; }
    const eq = piece.indexOf('=');
    const rawKey = (eq < 0 ? piece : piece.slice(0, eq)).trim().toLowerCase();
    const value = eq < 0 ? true : piece.slice(eq + 1);
    switch (rawKey) {
      case 'type': entry.type = String(value); break;
      case 'source': case 'src': entry.source = String(value); break;
      case 'destination': case 'dst': case 'target': entry.target = String(value); break;
      case 'readonly': case 'ro': entry.read_only = value === true || /^(true|1)$/i.test(String(value)); break;
      case 'bind-propagation': entry.bind = Object.assign(Object.create(null), { propagation: String(value) }); break;
      case 'volume-nocopy': entry.volume = Object.assign(Object.create(null), { nocopy: true }); break;
      case 'tmpfs-size': entry.tmpfs = Object.assign(Object.create(null), { size: String(value) }); break;
      case '': break;
      default: note('mountOption', { option: trimTo(rawKey, 40) });
    }
  }
  if (!entry.type) entry.type = entry.source && isHostPath(entry.source) ? 'bind' : 'volume';
  if (!entry.target) note('mountNoTarget', { mount: trimTo(spec, 80) });
  return entry;
}

/** Marks a sequence the emitter writes on one line: `["a", "b"]`. */
export class Flow {
  constructor(items) { this.items = items; }
}

/** An ordered list of key/value pairs written as a YAML mapping. */
export class Pairs {
  constructor(entries) { this.entries = entries; }
}

/* A port mapping is quoted by convention as much as by need, and reads far
   better that way in a compose file. */
export class Quoted {
  constructor(value) { this.value = value; }
}

/* Fields the compose schema types as a number: emitted unquoted when the
   value really is one, left as written otherwise. */
const NUMERIC = /^[-+]?\d+(\.\d+)?$/;
const numeric = (v) => (NUMERIC.test(String(v)) ? Number(v) : v);
const NUMERIC_KEYS = new Set(['cpus', 'cpu_shares', 'pids_limit', 'oom_score_adj', 'mem_swappiness']);

/* Fields copied straight from an option value to a compose key. */
const PLAIN_KEYS = ['restart', 'user', 'working_dir', 'hostname', 'domainname', 'mac_address',
  'mem_limit', 'memswap_limit', 'mem_reservation', 'mem_swappiness', 'cpus', 'cpu_shares',
  'cpuset', 'shm_size', 'ipc', 'pid', 'uts', 'userns_mode', 'cgroup_parent', 'cgroup',
  'isolation', 'runtime', 'platform', 'pull_policy', 'stop_signal', 'pids_limit', 'oom_score_adj'];

const LIST_KEYS = ['cap_add', 'cap_drop', 'devices', 'extra_hosts', 'dns', 'dns_search',
  'group_add', 'security_opt', 'sysctls', 'tmpfs', 'links', 'volumes_from', 'storage_opt'];

/* `--ulimit nofile=65535:131072` is a list on the command line but a mapping in
   compose, and the two bounds are two fields. Emitted as a list, compose
   refuses the file outright. */
function buildUlimits(specs, note) {
  const out = Object.create(null);
  for (const spec of specs) {
    const eq = spec.indexOf('=');
    if (eq < 0) { note('badUlimit', { option: trimTo(spec, 60) }); continue; }
    const name = spec.slice(0, eq).trim();
    const bounds = spec.slice(eq + 1).split(':');
    if (!name) { note('badUlimit', { option: trimTo(spec, 60) }); continue; }
    if (bounds.length === 1) { out[name] = numeric(bounds[0]); continue; }
    out[name] = Object.assign(Object.create(null), { soft: numeric(bounds[0]), hard: numeric(bounds[1]) });
  }
  return Object.keys(out).length ? out : null;
}

const FLAG_KEYS = ['privileged', 'read_only', 'init', 'stdin_open', 'tty', 'oom_kill_disable'];

function build({ image, argv, lists, values, flags, health, notes, ignored, note }) {
  const name = serviceName(values.container_name || image);
  const service = Object.create(null);
  const topVolumes = [];
  const topNetworks = [];

  service.image = image;
  if (values.container_name) service.container_name = values.container_name;

  /* ------------------------------ Network ----------------------------- */
  const networks = lists.networks || [];
  if (networks.length > 1) note('manyNetworks', { n: networks.length });
  for (const net of networks) {
    if (net.startsWith('container:')) { service.network_mode = net; note('networkContainer', { network: trimTo(net, 60) }); continue; }
    if (NETWORK_MODES.has(net)) { if (net !== 'default') service.network_mode = net; continue; }
    if (!topNetworks.includes(net)) topNetworks.push(net);
  }
  if (topNetworks.length) service.networks = topNetworks.slice();

  /* -------------------------------- Ports ----------------------------- */
  if (lists.ports) service.ports = lists.ports.map((p) => new Quoted(String(p)));
  if (lists.expose) service.expose = lists.expose.map((p) => new Quoted(String(p)));

  /* ------------------------------- Volumes ---------------------------- */
  const volumes = [];
  for (const spec of lists.volumes || []) {
    const parts = splitVolume(spec);
    if (parts.length >= 2 && parts[0] && !isHostPath(parts[0])) {
      if (!topVolumes.includes(parts[0])) topVolumes.push(parts[0]);
    }
    if (parts.length === 1) note('anonymousVolume', { path: trimTo(spec, 80) });
    volumes.push(spec);
  }
  for (const spec of lists.mounts || []) {
    const entry = parseMount(spec, note);
    if (entry.type === 'volume' && entry.source && !topVolumes.includes(entry.source)) topVolumes.push(entry.source);
    volumes.push(entry);
  }
  if (volumes.length) service.volumes = volumes;

  /* ---------------------------- Environment --------------------------- */
  if (lists.environment) {
    // The list form keeps duplicates and order, and never turns user input
    // into an object key — no `__proto__` to worry about.
    service.environment = lists.environment.map((e) => (e.includes('=') ? e : `${e}=`));
    for (const e of lists.environment) {
      if (!e.includes('=')) note('envPassthrough', { name: trimTo(e, 60) });
    }
  }
  if (lists.env_file) service.env_file = lists.env_file.slice();
  if (lists.labels) service.labels = lists.labels.map((l) => (l.includes('=') ? l : `${l}=`));

  /* ---------------------------- Plain fields -------------------------- */
  for (const key of PLAIN_KEYS) {
    if (values[key] !== undefined) service[key] = NUMERIC_KEYS.has(key) ? numeric(values[key]) : values[key];
  }
  // `user: 1000:1000` is a uid pair, and quoting it is both the convention and
  // the only way a YAML 1.1 reader cannot mistake it for a sexagesimal number.
  if (typeof service.user === 'string' && /^[\d:]+$/.test(service.user)) service.user = new Quoted(service.user);
  if (values.stop_grace_period !== undefined) {
    service.stop_grace_period = /^\d+$/.test(values.stop_grace_period) ? `${values.stop_grace_period}s` : values.stop_grace_period;
  }
  if (values.restart !== undefined && !/^(no|always|unless-stopped|on-failure)(:\d+)?$/.test(values.restart)) {
    note('badRestart', { value: trimTo(values.restart, 40) });
  }

  for (const key of LIST_KEYS) if (lists[key]) service[key] = lists[key].slice();
  // Both name a container by its own name; compose only knows services, and
  // refuses the file outright if the name is not one. Better said than found out.
  if (lists.volumes_from) note('otherContainer', { option: '--volumes-from', names: lists.volumes_from.join(', ') });
  if (lists.links) note('otherContainer', { option: '--link', names: lists.links.join(', ') });
  if (lists.ulimits) {
    const ulimits = buildUlimits(lists.ulimits, note);
    if (ulimits) service.ulimits = ulimits;
  }
  for (const key of FLAG_KEYS) if (flags[key] !== undefined) service[key] = flags[key];
  if (flags.privileged) note('privileged');

  /* ------------------------------ Logging ----------------------------- */
  if (values.log_driver || lists.log_opt) {
    const logging = Object.create(null);
    if (values.log_driver) logging.driver = values.log_driver;
    if (lists.log_opt) {
      const options = [];
      for (const opt of lists.log_opt) {
        const eq = opt.indexOf('=');
        if (eq < 0) { note('badLogOpt', { option: trimTo(opt, 60) }); continue; }
        options.push([opt.slice(0, eq), opt.slice(eq + 1)]);
      }
      if (options.length) logging.options = new Pairs(options);
    }
    service.logging = logging;
  }

  /* ---------------------------- Healthcheck --------------------------- */
  if (flags.no_healthcheck) {
    service.healthcheck = Object.assign(Object.create(null), { disable: true });
  } else if (Object.keys(health).length) {
    const hc = Object.create(null);
    if (health.test !== undefined) hc.test = new Flow(['CMD-SHELL', health.test]);
    else note('healthNoCmd');
    for (const key of ['interval', 'timeout', 'start_period', 'start_interval']) {
      if (health[key] !== undefined) hc[key] = health[key];
    }
    if (health.retries !== undefined) {
      const n = Number(health.retries);
      hc.retries = Number.isInteger(n) && n >= 0 ? n : health.retries;
    }
    service.healthcheck = hc;
  }

  /* ------------------------- Entrypoint / command --------------------- */
  if (values.entrypoint !== undefined) {
    service.entrypoint = new Flow([values.entrypoint]);
    note('entrypointShape');
  }
  if (argv.length) service.command = new Flow(argv.slice(0, LIMITS.entries));

  /* ----------------------------- Assembly ----------------------------- */
  const compose = Object.create(null);
  compose.services = Object.assign(Object.create(null), { [name]: service });
  if (topVolumes.length) {
    const decl = Object.create(null);
    for (const v of topVolumes) decl[v] = null;
    compose.volumes = decl;
  }
  if (topNetworks.length) {
    const decl = Object.create(null);
    // `docker run --network x` needs x to exist already: compose must not create it.
    for (const n of topNetworks) decl[n] = Object.assign(Object.create(null), { external: true });
    compose.networks = decl;
    note('externalNetworks', { names: topNetworks.join(', ') });
  }

  return { service: name, image, compose, notes, ignored };
}

/* --------------------------------- YAML ---------------------------------- */

/* Written by hand rather than pulled in: the repository takes no npm
   dependency, and the shapes emitted here are the handful built just above. */

const RESERVED = /^(y|Y|yes|Yes|YES|n|N|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF|null|Null|NULL|~)$/;
const PLAIN_SAFE = /^[A-Za-z0-9_./+@-][A-Za-z0-9 _./+@,:=-]*$/;

/* `22:22` is a sexagesimal number in YAML 1.1, which is how a port mapping
   silently becomes 1342. Anything made only of digits and colons is therefore
   quoted, even though a colon is otherwise fine inside a plain scalar. */
const SEXAGESIMAL = /^[-+]?[0-9][0-9_]*(:[0-5]?[0-9])+(\.[0-9]*)?$/;

/** A YAML scalar that reads back as exactly the string given. */
export function yamlScalar(value) {
  if (value instanceof Quoted) return quote(String(value.value));
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : quote(String(value));
  const s = String(value);
  if (s === '') return "''";
  if (RESERVED.test(s)) return quote(s);
  // Anything numeric-looking stays quoted: `1.0` and `08` must not change value.
  if (/^[-+]?\d[\d_]*(\.\d*)?([eE][-+]?\d+)?$/.test(s) || /^0[xob]/i.test(s)) return quote(s);
  if (SEXAGESIMAL.test(s)) return quote(s);
  // `- x` opens a list, `? x` a complex key, `: x` a value: a scalar that
  // starts that way has to be quoted or it changes the shape of the document.
  if (/^[-?:](\s|$)/.test(s)) return quote(s);
  if (!PLAIN_SAFE.test(s)) return quote(s);
  // A colon only ends a key when whitespace follows it, and `#` only starts a
  // comment when whitespace precedes it.
  if (/:\s/.test(s) || /\s#/.test(s)) return quote(s);
  if (/\s$/.test(s) || s.endsWith(':')) return quote(s);
  return s;
}

/* U+2028 and U+2029 are line terminators for some readers; escaped, along with
   the control characters, so a pasted value can never break the document. */
function quote(s) {
  let out = '"';
  for (const ch of String(s)) {
    const code = ch.codePointAt(0);
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) {
      out += `\\u${code.toString(16).padStart(4, '0')}`;
    } else out += ch;
  }
  return `${out}"`;
}

const isMapping = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && !(v instanceof Flow) && !(v instanceof Pairs) && !(v instanceof Quoted);

/** Renders the compose model. The walk stops at `LIMITS.depth`. */
export function toYaml(node, { indent = 2 } = {}) {
  const pad = ' '.repeat(Math.min(Math.max(Math.trunc(Number(indent)) || 2, 1), 8));
  const lines = [];
  emit(node, 0, lines, pad);
  return `${lines.join('\n')}\n`;
}

function emit(node, level, lines, pad) {
  if (level > LIMITS.depth) { lines.push(`${pad.repeat(LIMITS.depth)}# …`); return; }
  const prefix = pad.repeat(level);

  if (node instanceof Pairs) {
    for (const [key, value] of node.entries) lines.push(`${prefix}${yamlScalar(key)}: ${yamlScalar(value)}`);
    return;
  }

  if (Array.isArray(node)) {
    for (const item of node) {
      if (item instanceof Flow) { lines.push(`${prefix}- ${flow(item)}`); continue; }
      if (isMapping(item) || item instanceof Pairs) {
        const sub = [];
        emit(item, 0, sub, pad);
        if (!sub.length) { lines.push(`${prefix}- {}`); continue; }
        lines.push(`${prefix}- ${sub[0]}`);
        for (const line of sub.slice(1)) lines.push(prefix + pad + line);
        continue;
      }
      lines.push(`${prefix}- ${yamlScalar(item)}`);
    }
    return;
  }

  for (const [key, value] of Object.entries(node)) {
    const k = yamlScalar(key);
    if (value === null || value === undefined) { lines.push(`${prefix}${k}:`); continue; }
    if (value instanceof Flow) { lines.push(`${prefix}${k}: ${flow(value)}`); continue; }
    if (Array.isArray(value)) {
      if (!value.length) { lines.push(`${prefix}${k}: []`); continue; }
      lines.push(`${prefix}${k}:`);
      emit(value, level + 1, lines, pad);
      continue;
    }
    if (isMapping(value) || value instanceof Pairs) {
      const before = lines.length;
      lines.push(`${prefix}${k}:`);
      emit(value, level + 1, lines, pad);
      if (lines.length === before + 1) lines[before] = `${prefix}${k}: {}`;
      continue;
    }
    lines.push(`${prefix}${k}: ${yamlScalar(value)}`);
  }
}

const flow = (node) => `[${node.items.map((x) => quote(String(x))).join(', ')}]`;

/** The whole file, header comment included. */
export function toCompose(result, { indent = 2 } = {}) {
  return toYaml(result.compose, { indent });
}

/** Every note key this module can emit — the i18n test leans on it. */
export const NOTE_KEYS = [...new Set([
  'noDocker', 'noRun', 'unknownOption', 'missingValue', 'tooManyEntries', 'substitution',
  'expansion', 'pipeline', 'unbalanced', 'manyNetworks', 'networkContainer', 'externalNetworks',
  'anonymousVolume', 'mountOption', 'mountNoTarget', 'mountTooLong', 'envPassthrough',
  'badRestart', 'badLogOpt', 'badUlimit', 'privileged', 'healthNoCmd', 'entrypointShape',
  'otherContainer',
  ...Object.values(NO_COMPOSE_EQUIVALENT).map((k) => `opt.${k}`),
])];

/** Every error code `parseDockerRun` / `tokenize` can throw. */
export const ERROR_CODES = ['tooLong', 'tooManyTokens', 'empty', 'noImage'];
