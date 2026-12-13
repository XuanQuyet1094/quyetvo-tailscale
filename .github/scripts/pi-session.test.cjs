'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {enter, check} = require('./pi-session.cjs');

function fixture(overrides = {}) {
  const target = '100.64.0.7';
  const peer = {ID: 'test-pi', Online: true, ExitNodeOption: true, TailscaleIPs: [target], ...overrides.peer};
  const calls = [], warnings = [], sleeps = [], results = [];
  let selected = false, pings = 0, routes = 0, traces = 0;
  const run = args => {
    calls.push(args);
    if (args[0] === 'tailscale' && args[1] === 'status') {
      return JSON.stringify({BackendState: 'Running', Peer: {pi: peer},
        ExitNodeStatus: selected ? {ID: overrides.selectedId || peer.ID, Online: true} : undefined});
    }
    if (args[0] === 'tailscale' && args[1] === 'ping') {
      pings++;
      if (pings <= (overrides.pingFailures || 0)) throw new Error('Command failed for ' + target + ' and token=private-test-token');
      return 'pong';
    }
    if (args[0] === 'sudo') {
      selected = !args.includes('--exit-node=');
      if (selected && overrides.setFailure) throw new Error('raw command ' + target);
      return '';
    }
    if (args[0] === 'ip') {
      routes++;
      return JSON.stringify([{dev: routes <= (overrides.routeFailures || 0) ? 'eth0' : 'tailscale0'}]);
    }
    if (args[0] === 'curl' && args.includes('https://www.cloudflare.com/cdn-cgi/trace')) {
      traces++;
      return traces === 1 ? 'ip=192.0.2.10\nloc=US\n' : (overrides.trace || 'ip=198.51.100.8\nloc=VN\n');
    }
    if (args[0] === 'curl') {
      if (args.includes(overrides.failUrl)) throw Object.assign(new Error('network credentials private-test-token ' + target), overrides.failure);
      return '';
    }
    throw new Error('Unexpected mock command');
  };
  return {calls, warnings, sleeps, results, options: {env: {TS_PI_IP: target}, run,
    sleep: async ms => { sleeps.push(ms); }, warn: message => warnings.push(message), info: () => {},
    writeResult: result => results.push(result)}};
}
const isRestore = args => args[0] === 'sudo' && args.includes('--exit-node=');
const isRewards = args => args.includes('https://rewards.bing.com/') || args.includes('https://www.bing.com/');

test('transient Pi ping failure is retried before full egress verification', async () => {
  const f = fixture({pingFailures: 2});
  await enter(f.options);
  assert.equal(f.calls.filter(a => a[0] === 'tailscale' && a[1] === 'ping').length, 3);
  assert.deepEqual(f.sleeps, [5000, 5000]);
  assert.equal(f.calls.filter(isRewards).length, 2);
  assert.equal(f.calls.some(isRestore), false, 'verified enter retains the Pi route for the worker');
  assert.match(f.warnings[0], /pi-peer-ping/);
  assert.doesNotMatch(f.warnings.join('\n'), /100\.64\.0\.7|private-test-token/);
});

test('persistent ping failure stops before selecting any exit node', async () => {
  const f = fixture({pingFailures: 99});
  await assert.rejects(enter(f.options), error => {
    assert.match(error.message, /failed after 3 attempts.*pi-peer-ping/);
    assert.doesNotMatch(error.message, /100\.64\.0\.7|private-test-token/);
    return true;
  });
  assert.equal(f.calls.some(a => a[0] === 'sudo'), false);
  assert.equal(f.calls.some(isRewards), false);
});

test('an unavailable or unapproved Pi cannot pass readiness', async () => {
  for (const peer of [{Online: false}, {ExitNodeOption: false}, {ID: ''}]) {
    const f = fixture({peer});
    await assert.rejects(enter(f.options), /Pi readiness failed after 3 attempts/);
    assert.equal(f.calls.some(a => a[1] === 'ping' || a[0] === 'sudo'), false);
    assert.equal(f.calls.some(isRewards), false);
  }
});

test('route synchronization can recover but a persistent wrong route fails closed', async () => {
  const recovering = fixture({routeFailures: 2});
  await enter(recovering.options);
  assert.equal(recovering.calls.filter(isRewards).length, 2);
  const failed = fixture({routeFailures: 99});
  await assert.rejects(enter(failed.options), /internet-route-tailscale0/);
  assert.equal(failed.calls.some(isRestore), true);
  assert.equal(failed.calls.some(isRewards), false);
});

test('selecting a different exit node fails closed and restores runner routing', async () => {
  const f = fixture({selectedId: 'different-pi'});
  await assert.rejects(enter(f.options), /selected-exit-node-identity/);
  assert.equal(f.calls.some(isRestore), true);
  assert.equal(f.calls.some(isRewards), false);
});

test('IPv4 must be valid, changed, and in Vietnam before Rewards HTTPS', async () => {
  for (const [trace, stage] of [
    ['ip=invalid\nloc=VN\n', 'pi-egress-ipv4'],
    ['ip=192.0.2.10\nloc=VN\n', 'pi-egress-ipv4-change'],
    ['ip=198.51.100.8\nloc=US\n', 'pi-egress-country-vn']
  ]) {
    const f = fixture({trace});
    await assert.rejects(enter(f.options), new RegExp(stage));
    assert.equal(f.calls.some(isRestore), true);
    assert.equal(f.calls.some(isRewards), false);
  }
});

test('failed exit-node selection or HTTPS restores routing without printing command secrets', async () => {
  for (const settings of [{setFailure: true}, {failUrl: 'https://rewards.bing.com/'}]) {
    const f = fixture(settings);
    await assert.rejects(enter(f.options), error => {
      assert.match(error.message, /exit-node-selection|rewards-https/);
      assert.doesNotMatch(error.message, /100\.64\.0\.7|private-test-token/);
      return true;
    });
    assert.equal(f.calls.some(isRestore), true);
  }
});

test('independent health probe uses public HTTPS and restores routing after success', async () => {
  const f = fixture({pingFailures: 1});
  await check(f.options);
  assert.equal(f.calls.some(a => a.includes('https://example.com/')), true);
  assert.equal(f.calls.some(isRewards), false);
  assert.equal(f.calls.some(isRestore), true);
  assert.equal(f.results.length, 1);
  assert.equal(f.results[0].ok, true);
});

test('invalid target is rejected before any command or network request', async () => {
  const f = fixture();
  f.options.env.TS_PI_IP = '192.168.1.7';
  await assert.rejects(enter(f.options), /pi-address-configuration/);
  assert.equal(f.calls.length, 0);
});

test('HTTPS failures expose a fixed category only and stop processing', async () => {
  for (const [status, expected] of [[6,'DNS_ERROR'],[7,'CONNECT_ERROR'],[22,'HTTP_ERROR'],
    [28,'NETWORK_TIMEOUT'],[35,'TLS_ERROR'],[60,'TLS_ERROR'],[99,'UNKNOWN_NETWORK_ERROR']]) {
    const f = fixture({failUrl:'https://www.bing.com/', failure:{status}});
    await assert.rejects(enter(f.options), e => {
      assert.equal(e.message, 'Pi network check failed at bing-https [' + expected + ']; connection details withheld.');
      return true;
    });
    assert.ok(f.calls.some(isRestore));
  }
});
