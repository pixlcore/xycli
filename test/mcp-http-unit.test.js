const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const Path = require('node:path');
const { configuration } = require('../lib/mcp.js');
const { createContext } = require('../lib/mcp/context.js');
const factory = require('../lib/mcp/server.js');
const start = require('../lib/mcp/transports/http.js');
const tools = require('../lib/mcp/registry.js')();
const { decode, httpRPC } = require('./helpers/mcp.js');

test('HTTP advertises a static tool catalog for modern and legacy clients', async t => {
	// Both permission modes use the same static catalog capabilities. Check the
	// wire responses so an SDK default cannot silently re-enable notifications.
	for (const read_only of [false, true]) {
		const service = await start(factory(tools, createContext({}, { read_only })), { ...configuration({}, {}), port: 0, log() {} });
		t.after(() => service.close());
		const url = 'http://127.0.0.1:' + service.address.port + '/mcp';
		const headers = { Authorization: 'Bearer fixture-key' };
		const modern = await httpRPC(url, 'server/discover', {}, { headers, modern: true });
		const legacy = await httpRPC(url, 'initialize', {
			protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'xycli-test', version: '1' }
		}, { headers });
		for (const reply of [modern, legacy]) assert.deepEqual(reply.result.capabilities.tools, { listChanged: false });
		const listing = await httpRPC(url, 'tools/list', {}, { headers, modern: true });
		assert.equal(listing.result.tools.length, read_only ? 28 : tools.size);
	}
});

test('HTTP keeps intentional subscription refusals quiet and reports other protocol errors', async t => {
	const logs = [];
	const service = await start(factory(tools, createContext({})), { ...configuration({}, {}), port: 0, log: line => logs.push(line) });
	t.after(() => service.close());
	const url = 'http://127.0.0.1:' + service.address.port + '/mcp';
	const headers = { Authorization: 'Bearer fixture-key' };
	
	// Clients may subscribe despite listChanged:false. Keep the SDK's refusal
	// on the wire, without treating our deliberate zero limit as a server fault.
	for (let attempt = 0; attempt < 2; attempt++) {
		const response = await fetch(url, {
			method: 'POST', headers: {
				...headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
				'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'subscriptions/listen'
			},
			body: JSON.stringify({ jsonrpc: '2.0', id: attempt + 1, method: 'subscriptions/listen', params: {
				notifications: { toolsListChanged: true },
				_meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }
			} })
		});
		assert.equal(response.status, 200);
		assert.deepEqual((await decode(response)).error, { code: -32603, message: 'Subscription limit reached' });
	}
	assert.deepEqual(logs, []);
	
	// A mismatched routing header must still produce a useful diagnostic.
	// Include the caller's key in that header to exercise diagnostic redaction.
	const rejected = await httpRPC(url, 'tools/list', {}, {
		modern: true, headers: { ...headers, 'Mcp-Method': 'fixture-key' }
	});
	assert.ok(rejected.error);
	assert.equal(logs.length, 1);
	assert.match(logs[0], /^MCP protocol error on HTTP request: .*Mcp-Method/i);
	assert.doesNotMatch(logs[0], /fixture-key/);
	assert.ok((await httpRPC(url, 'tools/list', {}, { headers, modern: true })).result.tools.length);
});

test('HTTP protocol errors include the cause and redact each concurrent caller key', async t => {
	const logs = [];
	const service = await start(async ({ apiKey }) => {
		// A failed factory reaches the SDK's protocol error callback. Vary the
		// timing to verify request-scoped diagnostics across concurrent callers.
		await new Promise(resolve => setTimeout(resolve, apiKey === 'slow-secret' ? 20 : 1));
		throw new Error('Fixture setup failed for ' + apiKey);
	}, { ...configuration({}, {}), port: 0, log: line => logs.push(line) });
	t.after(() => service.close());
	const url = 'http://127.0.0.1:' + service.address.port + '/mcp';
	const replies = await Promise.all(['slow-secret', 'fast-secret'].map(key => httpRPC(url, 'server/discover', {}, {
		modern: true, headers: { Authorization: 'Bearer ' + key }
	})));
	assert.ok(replies.every(reply => reply.error));
	assert.deepEqual(logs, [
		'MCP protocol error on HTTP request: Fixture setup failed for [redacted]',
		'MCP protocol error on HTTP request: Fixture setup failed for [redacted]'
	]);
});

test('HTTP logs subscription faults other than the intentional zero limit', async t => {
	const logs = [];
	// Inject a nearby SDK diagnostic through its real error callback. A broad
	// match for subscription errors would hide a future nonzero capacity fault.
	const message = 'subscriptions/listen refused: subscription limit reached (1)';
	const service = await start(() => { throw new Error(message); }, {
		...configuration({}, {}), port: 0, log: line => logs.push(line)
	});
	t.after(() => service.close());
	const reply = await httpRPC('http://127.0.0.1:' + service.address.port + '/mcp', 'server/discover', {}, {
		modern: true, headers: { Authorization: 'Bearer fixture-key' }
	});
	assert.ok(reply.error);
	assert.deepEqual(logs, ['MCP protocol error on HTTP request: ' + message]);
});

test('HTTP adapter errors include their underlying cause', async t => {
	const logs = [];
	const service = await start(factory(tools, createContext({})), { ...configuration({}, {}), port: 0, log: line => logs.push(line) });
	t.after(() => service.close());
	// Node's web Request conversion rejects TRACE before MCP dispatch. Use a
	// native request because fetch itself refuses to send this HTTP method.
	const status = await new Promise((resolve, reject) => {
		const request = http.request({
			hostname: '127.0.0.1', port: service.address.port, path: '/mcp', method: 'TRACE',
			headers: { Authorization: 'Bearer fixture-key' }
		}, response => {
			response.resume();
			response.on('end', () => resolve(response.statusCode));
		});
		request.on('error', reject);
		request.end();
	});
	assert.equal(status, 500);
	assert.equal(logs.length, 1);
	assert.match(logs[0], /^MCP HTTP adapter error: .*TRACE.*unsupported/i);
});

test('HTTP serves both protocol generations, validates calls and rejects unauthorized access', async t => {
	let calls = 0;
	const context = createContext({ get_event: async (params, options) => { calls++; assert.equal(options.headers['X-API-Key'], 'test-token'); return { data: { code: 0, event: { id: params.id, revision: 1 } } }; } }, { read_only: true, api_key: 'server-key-must-not-be-used' });
	const options = { ...configuration({}, {}), port: 0, log() {} };
	const service = await start(factory(tools, context), options);
	t.after(() => service.close());
	const url = 'http://127.0.0.1:' + service.address.port + '/mcp';
	const headers = { Authorization: 'Bearer test-token' };
	for (const authorization of ['', 'Basic abc', 'Bearer', 'Bearer ', 'Bearer key extra']) {
		assert.equal((await fetch(url, { headers: { Authorization: authorization } })).status, 401);
	}
	assert.equal(calls, 0);
	assert.equal((await fetch(url, { headers: { ...headers, Origin: 'https://evil.example' } })).status, 403);
	assert.equal((await fetch(url + '/other', { headers })).status, 404);
	
	for (const modern of [false, true]) {
		const listing = await httpRPC(url, 'tools/list', {}, { headers, modern });
		assert.equal(listing.result.tools.length, 28);
		assert.ok(listing.result.tools.every(tool => tool.annotations.readOnlyHint));
		const response = await httpRPC(url, 'tools/call', { name: 'get_event', arguments: { id: 'e1' } }, { headers, modern });
		assert.equal(response.result.structuredContent.event.id, 'e1');
	}
	assert.equal(calls, 2);
	const invalid = await httpRPC(url, 'tools/call', { name: 'get_event', arguments: { id: 'bad/id' } }, { headers });
	assert.ok(invalid.error || invalid.result.isError);
	const forbidden = await httpRPC(url, 'tools/call', { name: 'delete_event', arguments: { id: 'e1' } }, { headers });
	assert.ok(forbidden.error || forbidden.result.isError);
	assert.equal(calls, 2);
	const malformed = await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: '{broken' });
	assert.equal(malformed.status, 400);
	// Send the declared size first: the adapter can reject it before reading a
	// body, without racing a megabyte upload against the closed connection.
	const oversizedStatus = await new Promise((resolve, reject) => {
		const req = http.request(url, { method: 'POST', headers: { ...headers, 'Content-Length': options.max_request_bytes + 1 } }, response => {
			response.resume();
			response.on('end', () => { resolve(response.statusCode); req.destroy(); });
		});
		req.on('error', reject);
		req.flushHeaders();
	});
	assert.equal(oversizedStatus, 413);
	
	// Exercise the real Host header instead of trusting URL-only validation.
	const status = await new Promise((resolve, reject) => {
		const req = http.get(url, { headers: { ...headers, Host: 'evil.example' } }, response => { response.resume(); resolve(response.statusCode); });
		req.on('error', reject);
	});
	assert.equal(status, 403);
	await service.close();
});

test('concurrent HTTP tools keep their keys across multiple API calls', async t => {
	const calls = [];
	const context = createContext({ get_event: async (params, options) => {
		assert.equal(options.headers['X-API-Key'], params.id + '-key');
		calls.push(options.headers['X-API-Key']);
		await new Promise(resolve => setTimeout(resolve, params.id === 'slow' ? 25 : 1));
		return { data: { code: 0, event: { id: params.id } } };
	} }, { api_key: 'server-key-must-not-be-used' });
	const custom = new Map(tools);
	const original = tools.get('get_event');
	custom.set('get_event', { ...original, async run(args, invocation) {
		await original.run(args, invocation);
		return original.run(args, invocation);
	} });
	const service = await start(factory(custom, context), { ...configuration({}, {}), port: 0, log() {} });
	t.after(() => service.close());
	const url = 'http://127.0.0.1:' + service.address.port + '/mcp';
	const replies = await Promise.all(['slow', 'fast'].map(id => httpRPC(url, 'tools/call', { name: 'get_event', arguments: { id } }, { headers: { Authorization: 'Bearer ' + id + '-key' } })));
	assert.deepEqual(replies.map(reply => reply.result.structuredContent.event.id), ['slow', 'fast']);
	assert.deepEqual(calls.sort(), ['fast-key', 'fast-key', 'slow-key', 'slow-key']);
});

test('HTTP tool errors redact the requesting client key', async t => {
	const context = createContext({ get_event: async (params, options) => ({
		err: 'Rejected key: ' + options.headers['X-API-Key']
	}) }, { api_key: 'server-default' });
	const service = await start(factory(tools, context), { ...configuration({}, {}), port: 0, log() {} });
	t.after(() => service.close());
	const url = 'http://127.0.0.1:' + service.address.port + '/mcp';
	const response = await httpRPC(url, 'tools/call', { name: 'get_event', arguments: { id: 'fixture' } }, {
		headers: { Authorization: 'Bearer client-secret' }
	});
	assert.equal(response.result.isError, true);
	assert.match(response.result.content[0].text, /\[redacted\]/);
	assert.doesNotMatch(JSON.stringify(response), /client-secret|server-default/);
});

test('HTTPS uses the same handler and verifies the configured certificate', async t => {
	const cert = Path.join(__dirname, 'fixtures/mcp/localhost.crt');
	const key = Path.join(__dirname, 'fixtures/mcp/localhost.key');
	const service = await start(factory(tools, createContext({})), {
		...configuration({}, {}), port: 0, tls_cert: cert, tls_key: key, log() {}
	});
	t.after(() => service.close());
	const response = await new Promise((resolve, reject) => {
		const request = https.request({
			hostname: '127.0.0.1', port: service.address.port, path: '/mcp', method: 'POST',
			ca: fs.readFileSync(cert), headers: { Authorization: 'Bearer fixture-key', 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
		}, response => {
			let body = '';
			response.on('data', chunk => { body += chunk; });
			response.on('end', () => resolve({ status: response.statusCode, body }));
		});
		request.on('error', reject);
		request.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }));
	});
	assert.equal(response.status, 200);
	assert.match(response.body, /create_event/);
});

test('HTTP disconnect cancels the tool context before its next upstream call', async t => {
	let entered;
	const entering = new Promise(resolve => { entered = resolve; });
	let cancelled;
	const cancellation = new Promise(resolve => { cancelled = resolve; });
	let calls = 0;
	const context = createContext({ get_event: async () => { calls++; return { data: { code: 0 } }; } });
	const custom = new Map(tools);
	const original = tools.get('get_event');
	custom.set('get_event', { ...original, async run(args, invocation) {
		entered();
		await new Promise(resolve => invocation.signal.addEventListener('abort', resolve, { once: true }));
		await assert.rejects(invocation.callAPI('get_event', { id: args.id }), /cancelled/);
		cancelled();
		return {};
	} });
	const service = await start(factory(custom, context), { ...configuration({}, {}), port: 0, log() {} });
	t.after(() => service.close());
	const request = http.request({
		hostname: '127.0.0.1', port: service.address.port, path: '/mcp', method: 'POST',
		headers: { Authorization: 'Bearer fixture-key', 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
	});
	request.on('error', () => {});
	request.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_event', arguments: { id: 'e1' } } }));
	await entering;
	request.destroy();
	await Promise.race([cancellation, new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('Cancellation did not reach the tool')), 2000); timer.unref(); })]);
	assert.equal(calls, 0);
});

test('new HTTP mutations use each client key and read-only mode rejects every write tool', async t => {
	const calls = [];
	const context = createContext({ update_ticket: async (params, options) => {
		const key = options.headers['X-API-Key'];
		calls.push({ key, params });
		if (key === 'restricted-key') return { data: { code: 'access', description: 'Permission denied' } };
		return { data: { code: 0, ticket: { id: params.id, status: params.status } } };
	} }, { api_key: 'server-key' });
	const service = await start(factory(tools, context), { ...configuration({}, {}), port: 0, log() {} });
	t.after(() => service.close());
	const url = 'http://127.0.0.1:' + service.address.port + '/mcp';
	const replies = await Promise.all(['allowed-key', 'restricted-key'].map(key => httpRPC(url, 'tools/call', {
		name: 'update_ticket', arguments: { id: 't1', changes: { status: 'closed' } }
	}, { modern: true, headers: { Authorization: 'Bearer ' + key } })));
	assert.equal(replies[0].result.structuredContent.ticket.status, 'closed');
	assert.equal(replies[1].result.isError, true);
	assert.match(replies[1].result.content[0].text, /Permission denied/);
	assert.deepEqual(calls.map(call => call.key).sort(), ['allowed-key', 'restricted-key']);
	
	let forbiddenCalls = 0;
	const readOnly = createContext(new Proxy({}, { get() { return async () => { forbiddenCalls++; throw new Error('Must not call the SDK'); }; } }), { read_only: true });
	const readonlyService = await start(factory(tools, readOnly), { ...configuration({}, {}), port: 0, log() {} });
	t.after(() => readonlyService.close());
	const readonlyURL = 'http://127.0.0.1:' + readonlyService.address.port + '/mcp';
	const headers = { Authorization: 'Bearer readonly-key' };
	const listing = await httpRPC(readonlyURL, 'tools/list', {}, { headers });
	assert.deepEqual(listing.result.tools.map(tool => tool.name).sort(), [
		'get_alert', 'get_channel', 'get_event', 'get_event_options', 'get_group', 'get_job', 'get_job_log',
		'get_monitor', 'get_plugin', 'get_tag', 'get_web_hook', 'get_workflow_job_outputs', 'list_active_jobs', 'list_alerts',
		'list_channels', 'list_events', 'list_groups', 'list_monitors', 'list_plugins', 'list_servers',
		'list_tags', 'list_web_hooks', 'search_alerts', 'search_jobs', 'search_snapshots',
		'tail_job_log', 'test_alert', 'test_monitor'
	]);
	for (const tool of tools.values()) {
		if (tool.description.annotations.readOnlyHint) continue;
		const reply = await httpRPC(readonlyURL, 'tools/call', { name: tool.description.name, arguments: {} }, { headers });
		assert.ok(reply.error || reply.result.isError, tool.description.name);
	}
	assert.equal(forbiddenCalls, 0);
});

test('HTTP job output tools scope raw downloads and every child lookup to the caller key', async t => {
	const calls = [];
	const context = createContext({
		get_job_log: async (params, options) => {
			const key = options.headers['X-API-Key'];
			calls.push({ method: 'log', id: params.id, key });
			assert.equal(options.retries, 0);
			if (key === 'denied-key') return { err: 'Permission denied denied-key' };
			await new Promise(resolve => setTimeout(resolve, key === 'slow-key' ? 20 : 1));
			options.download.end('Log for ' + key);
			return { resp: { statusCode: 200 } };
		},
		get_job: async (params, options) => {
			const key = options.headers['X-API-Key'];
			calls.push({ method: 'job', id: params.id, key });
			return { data: { code: 0, token: 'private-token', job: params.id === 'parent' ? {
				id: 'parent', type: 'workflow', final: true, workflow: { jobs: { node: [{ id: 'child' }] } }
			} : { id: params.id, final: true, output: key } } };
		}
	}, { api_key: 'server-key', read_only: true });
	const service = await start(factory(tools, context), { ...configuration({}, {}), port: 0, log() {} });
	t.after(() => service.close());
	const url = 'http://127.0.0.1:' + service.address.port + '/mcp';
	const replies = await Promise.all(['slow-key', 'fast-key', 'denied-key'].map(key => httpRPC(url, 'tools/call', {
		name: 'get_job_log', arguments: { id: 'log' }
	}, { modern: true, headers: { Authorization: 'Bearer ' + key } })));
	assert.equal(replies[0].result.structuredContent.text, 'Log for slow-key');
	assert.equal(replies[1].result.structuredContent.text, 'Log for fast-key');
	assert.equal(replies[2].result.isError, true);
	assert.doesNotMatch(JSON.stringify(replies[2]), /denied-key|server-key/);
	const workflow = await httpRPC(url, 'tools/call', { name: 'get_workflow_job_outputs', arguments: { id: 'parent' } }, {
		headers: { Authorization: 'Bearer reader-key' }
	});
	assert.equal(workflow.result.structuredContent.rows[0].output, 'reader-key');
	assert.doesNotMatch(JSON.stringify(workflow), /private-token|server-key/);
	assert.deepEqual(calls.slice(-2), [
		{ method: 'job', id: 'parent', key: 'reader-key' }, { method: 'job', id: 'child', key: 'reader-key' }
	]);
});
