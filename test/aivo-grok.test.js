'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const plugin = require('../bin/aivo-grok');
const BIN = path.join(__dirname, '..', 'bin', 'aivo-grok');

test('manifest declares a coding-agent with native transcripts and the endpoint handoff', () => {
  const m = plugin.manifest();
  assert.equal(m.name, 'grok');
  assert.equal(m.protocol, '1');
  assert.equal(m.type, 'coding-agent');
  assert.deepEqual(m.roles, ['subcommand']);
  assert.deepEqual(m.capabilities, ['endpoint', 'spawn']);
  // We deliberately don't declare `stats`: all inference goes through aivo's
  // endpoint, so its own accounting is authoritative — `stats` would zero it out.
  assert.equal(m.capabilities.includes('stats'), false);
  assert.equal(m.requires[0].bin, 'grok');
  // Native export → labeled `source: grok`, with no borrowed `dir`.
  assert.equal(m.transcripts.format, 'native');
  assert.equal(m.transcripts.dir, undefined);
  // Manifest must be a single clean JSON object (the probe reads stdout).
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(m)));
});

test('--aivo-manifest prints exactly one JSON object', () => {
  const r = spawnSync(process.execPath, [BIN, '--aivo-manifest'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).name, 'grok');
});

test('help documents the aivo-intercepted flags it claims to (documents_aivo_flags)', () => {
  assert.equal(plugin.manifest().documents_aivo_flags, true);
  const help = plugin.helpText();
  for (const flag of ['-k', '-m', '--debug']) {
    assert.ok(help.includes(flag), `help should mention ${flag}`);
  }
});

test('parseArgs keeps meta flags and passes everything else through', () => {
  const o = plugin.parseArgs(['--aivo-print-config', '-p', 'hello', '--effort', 'high']);
  assert.equal(o.printConfig, true);
  assert.deepEqual(o.passthrough, ['-p', 'hello', '--effort', 'high']);
});

test('parseArgs swallows leaked aivo flags so they never reach grok', () => {
  // aivo normally strips -k/-m/--debug, but a dispatch race can leak them; if
  // forwarded, grok dies on `error: unexpected argument '-k'`. We drop them.
  const o = plugin.parseArgs(['-k', 'q47', '-m', 'deepseek-v4-flash', '--debug', '-p', 'hi', '--effort', 'high']);
  assert.deepEqual(o.passthrough, ['-p', 'hi', '--effort', 'high']);
  // bare -k (value is another flag → not consumed) + inline --model= form
  const b = plugin.parseArgs(['-k', '--model=foo', '-p', 'x']);
  assert.deepEqual(b.passthrough, ['-p', 'x']);
});

test('flagValue reads --flag value pairs', () => {
  const argv = ['--aivo-export-transcript', '--cwd', '/tmp/x', '--ts', '2026-06-09T00:00:00Z'];
  assert.equal(plugin.flagValue(argv, '--cwd'), '/tmp/x');
  assert.equal(plugin.flagValue(argv, '--ts'), '2026-06-09T00:00:00Z');
  assert.equal(plugin.flagValue(argv, '--missing'), undefined);
});

test('resolveConnection requires the endpoint handoff', () => {
  assert.throws(() => plugin.resolveConnection({}), /didn't provide an endpoint/);
});

test('resolveConnection returns the gateway and strips a trailing slash', () => {
  const conn = plugin.resolveConnection({
    AIVO_ENDPOINT_URL: 'http://127.0.0.1:9000/v1/',
    AIVO_ENDPOINT_TOKEN: 'tok',
    AIVO_KEY_MODEL: 'some-model',
  });
  assert.equal(conn.baseUrl, 'http://127.0.0.1:9000/v1');
  assert.equal(conn.token, 'tok');
  assert.equal(conn.model, 'some-model');
});

test('resolveConnection parses the advisory AIVO_MODEL_* limits, tolerating junk', () => {
  const base = { AIVO_ENDPOINT_URL: 'http://127.0.0.1:9000/v1', AIVO_ENDPOINT_TOKEN: 'tok' };
  const conn = plugin.resolveConnection({
    ...base,
    AIVO_MODEL_CONTEXT_WINDOW: '200000',
    AIVO_MODEL_MAX_OUTPUT_TOKENS: '8192',
  });
  assert.equal(conn.contextWindow, 200000);
  assert.equal(conn.maxOutputTokens, 8192);
  // Absent vars mean aivo doesn't know — and a malformed value is treated the same.
  const none = plugin.resolveConnection(base);
  assert.equal(none.contextWindow, undefined);
  assert.equal(none.maxOutputTokens, undefined);
  for (const bad of ['', '  ', 'lots', '-1', '0', '1.5', 'NaN']) {
    const c = plugin.resolveConnection({ ...base, AIVO_MODEL_CONTEXT_WINDOW: bad });
    assert.equal(c.contextWindow, undefined, `"${bad}" should be ignored`);
  }
});

test('modelLimitsToml pins the limits as a [model.<id>] override, only when known', () => {
  const both = plugin.modelLimitsToml({ model: 'm1', contextWindow: 200000, maxOutputTokens: 8192 });
  assert.match(both, /^\[model\."m1"\]$/m);
  assert.match(both, /^context_window = 200000$/m);
  assert.match(both, /^max_completion_tokens = 8192$/m);
  // Partial knowledge → only the known field; nothing known → no file at all.
  const ctxOnly = plugin.modelLimitsToml({ model: 'm1', contextWindow: 131072 });
  assert.match(ctxOnly, /^context_window = 131072$/m);
  assert.doesNotMatch(ctxOnly, /max_completion_tokens/);
  assert.equal(plugin.modelLimitsToml({ model: 'm1' }), null);
  assert.equal(plugin.modelLimitsToml({ contextWindow: 1000 }), null);
  // Model ids land in a TOML quoted key — exotic ones must stay well-formed.
  const exotic = plugin.modelLimitsToml({ model: 'hf:own"er\\repo', contextWindow: 4096 });
  assert.match(exotic, /^\[model\."hf:own\\"er\\\\repo"\]$/m);
});

test('buildChildEnv maps the handoff onto grok BYOK env vars', () => {
  const env = plugin.buildChildEnv(
    { PATH: '/usr/bin' },
    { baseUrl: 'http://127.0.0.1:9000/v1', token: 'tok', model: 'm1' },
  );
  assert.equal(env.GROK_MODELS_BASE_URL, 'http://127.0.0.1:9000/v1');
  assert.equal(env.XAI_API_KEY, 'tok');
  assert.equal(env.GROK_DEFAULT_MODEL, 'm1');
  assert.equal(env.PATH, '/usr/bin'); // base env preserved
});

test('buildChildEnv pins grok\'s auxiliary models to the resolved model (no grok-build leak)', () => {
  // grok's title/suggestions/web-search/image sub-features default to `grok-build`,
  // which 400s on non-xAI keys — pin them all to the user's model.
  const env = plugin.buildChildEnv({}, { baseUrl: 'http://x/v1', token: 't', model: 'deepseek-v4-flash' });
  for (const v of plugin.GROK_AUX_MODEL_VARS) {
    assert.equal(env[v], 'deepseek-v4-flash', `${v} should be pinned`);
  }
  assert.equal(env.GROK_GOAL_USE_CURRENT_MODEL_ONLY, '1');

  // A value the user already exported wins.
  const deferred = plugin.buildChildEnv(
    { GROK_WEB_SEARCH_MODEL: 'their-choice' },
    { baseUrl: 'http://x/v1', token: 't', model: 'm1' },
  );
  assert.equal(deferred.GROK_WEB_SEARCH_MODEL, 'their-choice');
  assert.equal(deferred.GROK_SESSION_SUMMARY_MODEL, 'm1');
});

test('buildChildEnv disables grok\'s self-updater (fresh homes else re-download ~125MB per launch)', () => {
  // Each launch gets a throwaway GROK_HOME, so grok's per-home update cache never
  // persists — its auto-updater would re-fire (and re-download) on every launch when
  // a newer grok exists. aivo owns the binary, so we turn it off. Defer to the user.
  const env = plugin.buildChildEnv({}, { baseUrl: 'http://x/v1', token: 't', model: 'm1' });
  assert.equal(env.GROK_DISABLE_AUTOUPDATER, '1');
  // ...even with no model resolved (applies to every launch, not just model-pinned ones).
  const noModel = plugin.buildChildEnv({}, { baseUrl: 'http://x/v1', token: 't' });
  assert.equal(noModel.GROK_DISABLE_AUTOUPDATER, '1');
  // A user who set it wins.
  const pinned = plugin.buildChildEnv(
    { GROK_DISABLE_AUTOUPDATER: '0' },
    { baseUrl: 'http://x/v1', token: 't', model: 'm1' },
  );
  assert.equal(pinned.GROK_DISABLE_AUTOUPDATER, '0');
});

test('buildChildEnv gives each launch a fresh, isolated GROK_HOME (no shared lock → no hang/cross-talk)', () => {
  const base = { AIVO_CONFIG_DIR: '/cfg' };
  const a = plugin.buildChildEnv(base, { baseUrl: 'http://x/v1', token: 't', model: 'deepseek-v4-flash' });
  const b = plugin.buildChildEnv(base, { baseUrl: 'http://x/v1', token: 't', model: 'deepseek-v4-flash' });
  // Under the per-model-prefixed grok-homes base...
  assert.match(a.GROK_HOME, /^\/cfg\/grok-homes\/deepseek-v4-flash-/);
  // ...but unique per launch (even same model), so two windows never share a home.
  assert.notEqual(a.GROK_HOME, b.GROK_HOME);
  // the leader socket lives INSIDE the per-launch home (both must be isolated).
  assert.equal(a.GROK_LEADER_SOCKET, path.join(a.GROK_HOME, 'leader.sock'));
  assert.notEqual(a.GROK_LEADER_SOCKET, b.GROK_LEADER_SOCKET);
  // hf:/path-ish ids are slugged to a safe dir name
  assert.equal(plugin.sanitizeModel('hf:owner/repo'), 'hf_owner_repo');
  assert.match(plugin.aivoGrokHome({ AIVO_CONFIG_DIR: '/cfg' }, 'hf:o/r').split('/').pop(), /^hf_o_r-/);
  // a user-set GROK_HOME wins
  const pinned = plugin.buildChildEnv(
    { GROK_HOME: '/my/grok' },
    { baseUrl: 'http://x/v1', token: 't', model: 'm1' },
  );
  assert.equal(pinned.GROK_HOME, '/my/grok');
});

// Launch the real entry against a stub grok (via the GROK_BIN test hook) that
// prints its GROK_HOME, so we can inspect what the plugin staged in the home.
function launchWithStubGrok(extraEnv) {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'grokcfg-'));
  const stub = path.join(cfg, 'fake-grok');
  fs.writeFileSync(stub, '#!/bin/sh\nprintf \'%s\\n\' "$GROK_HOME"\n');
  fs.chmodSync(stub, 0o755);
  const r = spawnSync(process.execPath, [BIN], {
    encoding: 'utf8',
    env: {
      ...process.env,
      AIVO_CONFIG_DIR: cfg,
      AIVO_ENDPOINT_URL: 'http://127.0.0.1:9000/v1',
      AIVO_ENDPOINT_TOKEN: 'tok',
      AIVO_KEY_MODEL: 'deepseek-v4-flash',
      GROK_BIN: stub,
      GROK_HOME: '', // don't inherit a real one
      ...extraEnv,
    },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

test('launch writes the model-limits config.toml into the fresh GROK_HOME', { skip: process.platform === 'win32' }, () => {
  const home = launchWithStubGrok({
    AIVO_MODEL_CONTEXT_WINDOW: '200000',
    AIVO_MODEL_MAX_OUTPUT_TOKENS: '8192',
  });
  const toml = fs.readFileSync(path.join(home, 'config.toml'), 'utf8');
  assert.match(toml, /^\[model\."deepseek-v4-flash"\]$/m);
  assert.match(toml, /^context_window = 200000$/m);
  assert.match(toml, /^max_completion_tokens = 8192$/m);
});

test('launch leaves config.toml absent when aivo provides no limits (grok defaults stand)', { skip: process.platform === 'win32' }, () => {
  const home = launchWithStubGrok({});
  assert.equal(fs.existsSync(path.join(home, 'config.toml')), false);
});

test('gcOldGrokHomes removes only homes older than the retention window', () => {
  const fs2 = require('node:fs');
  const cfg = fs2.mkdtempSync(path.join(os.tmpdir(), 'grokgc-'));
  const base = path.join(cfg, 'grok-homes');
  fs2.mkdirSync(base, { recursive: true });
  const fresh = path.join(base, 'm-fresh');
  const old = path.join(base, 'm-old');
  fs2.mkdirSync(fresh);
  fs2.mkdirSync(old);
  const eightDays = 8 * 24 * 60 * 60 * 1000;
  fs2.utimesSync(old, new Date(Date.now() - eightDays), new Date(Date.now() - eightDays));
  plugin.gcOldGrokHomes({ AIVO_CONFIG_DIR: cfg }, Date.now());
  assert.equal(fs2.existsSync(fresh), true, 'recent home kept');
  assert.equal(fs2.existsSync(old), false, 'stale home removed');
});

test('encodeCwdDir matches grok\'s url-encoded session dir', () => {
  assert.equal(plugin.encodeCwdDir('/private/tmp/grok/wd'), '%2Fprivate%2Ftmp%2Fgrok%2Fwd');
});

test('grokMessageToShare skips system + synthetic context, keeps real turns', () => {
  assert.equal(plugin.grokMessageToShare({ type: 'system', content: 'big prompt' }), null);
  assert.equal(
    plugin.grokMessageToShare({ type: 'user', content: [{ type: 'text', text: 'ctx' }], synthetic_reason: 'env' }),
    null,
  );
  const user = plugin.grokMessageToShare({ type: 'user', content: [{ type: 'text', text: 'say hi' }] });
  assert.equal(user.role, 'user');
  assert.deepEqual(user.content, [{ type: 'text', text: 'say hi' }]);
  // assistant content is a plain string + model_id in grok's real shape.
  const asst = plugin.grokMessageToShare({ type: 'assistant', content: 'Hello!', model_id: 'grok-build' });
  assert.equal(asst.role, 'assistant');
  assert.equal(asst.model, 'grok-build');
  assert.deepEqual(asst.content, [{ type: 'text', text: 'Hello!' }]);
});

test('user turns unwrap <user_query> and drop grok\'s injected <user_info> envelope', () => {
  // grok's real shapes (verified from a share): the env block is its own user turn
  // (no synthetic_reason) and the prompt is wrapped — both render folded otherwise.
  const info = plugin.grokMessageToShare({
    type: 'user',
    content: [{ type: 'text', text: '<user_info>\nOS Version: macos\nWorkspace Path: /tmp/hi\n</user_info>' }],
  });
  assert.equal(info, null, 'the <user_info> env block should be dropped');

  const query = plugin.grokMessageToShare({
    type: 'user',
    content: [{ type: 'text', text: '<user_query>\nhello\n</user_query>' }],
  });
  assert.deepEqual(query.content, [{ type: 'text', text: 'hello' }], 'prompt unwrapped to bare text');

  // a plain prompt (no wrapper) is left untouched
  const plain = plugin.normalizeUserBlocks([{ type: 'text', text: 'just hello' }]);
  assert.deepEqual(plain, [{ type: 'text', text: 'just hello' }]);
});

test('grok 0.2.9x bundles several context sections into ONE user turn — still dropped', () => {
  // Real 0.2.93 shape: env context is a single user turn holding multiple envelopes
  // (mixed `-`/`_` spellings), so the old single-envelope regex missed it and the
  // whole block leaked into the share as if the user typed it.
  const combined =
    '<user_info>\nOS Version: macos\nWorkspace Path: /tmp/x\n</user_info>\n\n' +
    '<git_status>\nOn branch main\nnothing to commit\n</git_status>';
  assert.equal(plugin.isPureEnvContext(combined), true);
  assert.equal(
    plugin.grokMessageToShare({ type: 'user', content: [{ type: 'text', text: combined }] }),
    null,
    'the bundled env context turn should be dropped',
  );
  // `<system-reminder>` (hyphen spelling) on its own is dropped too.
  assert.equal(plugin.isPureEnvContext('<system-reminder>\nskills…\n</system-reminder>'), true);
  // A real prompt that merely mentions such a tag is NOT dropped.
  assert.equal(plugin.isPureEnvContext('please explain this <git_status> output'), false);
  assert.equal(plugin.isPureEnvContext('<user_info>partial with no close'), false);
});

test('grokMessageToShare maps tool calls/results and reasoning (best-effort shapes)', () => {
  const m = plugin.grokMessageToShare({
    type: 'assistant',
    content: [
      { type: 'thinking', text: 'let me run it' },
      { type: 'tool_call', id: 'c1', name: 'bash', arguments: '{"command":"echo hi"}' },
    ],
  });
  assert.equal(m.reasoning, 'let me run it');
  const call = m.content.find((b) => b.type === 'tool_call');
  assert.equal(call.name, 'bash');
  assert.deepEqual(call.arguments, { command: 'echo hi' });

  // OpenAI-shaped assistant tool_calls carried alongside content.
  const oa = plugin.grokMessageToShare({
    type: 'assistant',
    content: '',
    tool_calls: [{ id: 'c2', function: { name: 'read', arguments: '{"path":"a.txt"}' } }],
  });
  assert.equal(oa.content[0].name, 'read');
  assert.deepEqual(oa.content[0].arguments, { path: 'a.txt' });

  const res = plugin.grokMessageToShare({
    type: 'tool',
    content: [{ type: 'tool_result', id: 'c1', status: 'success', output: 'hi\n' }],
  });
  assert.equal(res.role, 'tool');
  assert.equal(res.content[0].type, 'tool_result');
  assert.equal(res.content[0].ok, true);
  assert.equal(res.content[0].output, 'hi\n');
});

// --- full --aivo-export-transcript round-trip against a fixture grok home -----

function writeSession(home, cwd, sessionId, summary, chatLines) {
  const dir = path.join(home, 'sessions', plugin.encodeCwdDir(cwd), sessionId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary));
  fs.writeFileSync(
    path.join(dir, 'chat_history.jsonl'),
    chatLines.map((l) => JSON.stringify(l)).join('\n') + '\n',
  );
  return dir;
}

test('findRunSession picks the session in cwd nearest the run timestamp', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'grokhome-'));
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'grokwd-')));
  writeSession(home, cwd, 'sess-early', { info: { id: 'sess-early' }, created_at: '2026-06-09T10:00:00Z', updated_at: '2026-06-09T10:00:05Z' }, [
    { type: 'user', content: [{ type: 'text', text: 'a' }] },
  ]);
  writeSession(home, cwd, 'sess-late', { info: { id: 'sess-late' }, created_at: '2026-06-09T12:00:00Z', updated_at: '2026-06-09T12:00:05Z' }, [
    { type: 'user', content: [{ type: 'text', text: 'b' }] },
  ]);
  const near = plugin.findRunSession(cwd, Date.parse('2026-06-09T12:00:01Z'), { GROK_HOME: home, AIVO_CONFIG_DIR: home });
  assert.equal(path.basename(near.dir), 'sess-late');
});

test('--aivo-export-transcript emits a valid grok SharePayload', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'grokhome-'));
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'grokwd-')));
  writeSession(
    home,
    cwd,
    '019eac-session',
    {
      info: { id: '019eac-session', cwd },
      generated_title: 'say hi',
      current_model_id: 'grok-build',
      created_at: '2026-06-09T12:49:39Z',
      updated_at: '2026-06-09T12:52:39Z',
    },
    [
      { type: 'system', content: 'You are Grok…' },
      // grok's real shape: env context as its own user turn + the wrapped prompt.
      { type: 'user', content: [{ type: 'text', text: `<user_info>\nWorkspace Path: ${cwd}\n</user_info>` }] },
      { type: 'user', content: [{ type: 'text', text: '<user_query>\nsay hi\n</user_query>' }] },
      { type: 'assistant', content: 'Hello! All done.', model_id: 'grok-build' },
    ],
  );

  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'grokcfg-'));
  const r = spawnSync(
    process.execPath,
    [BIN, '--aivo-export-transcript', '--cwd', cwd, '--ts', '2026-06-09T12:52:00Z'],
    { encoding: 'utf8', env: { ...process.env, GROK_HOME: home, AIVO_CONFIG_DIR: cfg } },
  );
  assert.equal(r.status, 0, r.stderr);
  const p = JSON.parse(r.stdout);
  assert.equal(p.schema_version, '1');
  assert.equal(p.source_cli, 'grok');
  assert.equal(p.session_id, '019eac-session');
  assert.equal(p.project.root, cwd);
  assert.equal(p.created_at, '2026-06-09T12:49:39Z');
  // system + synthetic context dropped → only the real user turn + assistant.
  assert.equal(p.messages.length, 2);
  assert.equal(p.messages[0].role, 'user');
  assert.deepEqual(p.messages[0].content, [{ type: 'text', text: 'say hi' }]);
  assert.equal(p.messages[1].role, 'assistant');
  assert.equal(p.messages[1].model, 'grok-build');
  assert.deepEqual(p.messages[1].content, [{ type: 'text', text: 'Hello! All done.' }]);
  // meta is present and valid (aivo re-stamps it).
  assert.equal(p.meta.redacted, false);
  assert.ok(p.meta.served_at);
});

test('--aivo-export-transcript finds a session living under a per-model GROK_HOME (no GROK_HOME passed)', () => {
  // Mirrors the real share invocation: aivo runs the export with AIVO_CONFIG_DIR
  // but no GROK_HOME, while the run's session lives under grok-homes/<model>/.
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'grokcfg-'));
  const home = path.join(cfg, 'grok-homes', 'deepseek-v4-flash');
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'grokwd-')));
  writeSession(home, cwd, 'per-model-sess', { info: { id: 'per-model-sess' }, created_at: '2026-06-09T12:00:00Z', updated_at: '2026-06-09T12:00:05Z' }, [
    { type: 'user', content: [{ type: 'text', text: '<user_query>\nhi there\n</user_query>' }] },
    { type: 'assistant', content: 'Hello!', model_id: 'deepseek-v4-flash' },
  ]);
  const r = spawnSync(
    process.execPath,
    [BIN, '--aivo-export-transcript', '--cwd', cwd, '--ts', '2026-06-09T12:00:03Z'],
    { encoding: 'utf8', env: { ...process.env, AIVO_CONFIG_DIR: cfg, GROK_HOME: '' } },
  );
  assert.equal(r.status, 0, r.stderr);
  const p = JSON.parse(r.stdout);
  assert.equal(p.session_id, 'per-model-sess');
  assert.deepEqual(p.messages[0].content, [{ type: 'text', text: 'hi there' }]);
});

test('--aivo-export-transcript exits 1 when no session matches', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'grokhome-empty-'));
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'grokcfg-'));
  const r = spawnSync(
    process.execPath,
    [BIN, '--aivo-export-transcript', '--cwd', '/tmp/nope', '--ts', '2026-06-09T00:00:00Z'],
    { encoding: 'utf8', env: { ...process.env, GROK_HOME: home, AIVO_CONFIG_DIR: cfg } },
  );
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no grok session matched/);
});
