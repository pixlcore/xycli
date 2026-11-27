const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { httpRPC, stdioClient } = require('./helpers/mcp.js');

test('modern STDIO advertises a static catalog and logs useful protocol errors', async t => {
	const client = stdioClient(t, { XYOPS_BASE_URL: 'http://127.0.0.1:1', XYOPS_API_KEY: 'fixture-key' });
	const _meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
	assert.deepEqual((await client.request('server/discover', { _meta })).result.capabilities.tools, { listChanged: false });
	assert.ok((await client.request('tools/list', { _meta })).result.tools.length);
	
	// Once modern traffic pins the connection, legacy requests are rejected.
	// Observe stderr before sending to avoid missing a fast child's diagnostic.
	const diagnostic = once(client.child.stderr, 'data', { signal: AbortSignal.timeout(5000) });
	assert.ok((await client.initialize()).error);
	await diagnostic;
	assert.match(client.stderr(), /MCP protocol error on stdin: Rejected 2025-era request/);
	assert.doesNotMatch(client.stderr(), /fixture-key/);
	assert.ok((await client.request('tools/list', { _meta })).result.tools.length);
	client.child.stdin.end();
	assert.equal((await client.exit)[0], 0);
});

test('STDIO uses the real CLI and SDK with protocol-only stdout and clean EOF', async t => {
	let calls = 0;
	const backend = http.createServer((request, response) => {
		calls++;
		assert.equal(request.headers['x-api-key'], 'fixture-key');
		assert.ok(request.url.startsWith('/api/app/get_event/v1'));
		response.setHeader('Content-Type', 'application/json');
		response.end(JSON.stringify({ code: 0, event: { id: 'fixture', revision: 2 } }));
	});
	await new Promise(resolve => backend.listen(0, '127.0.0.1', resolve));
	t.after(() => new Promise(resolve => { backend.close(resolve); backend.closeAllConnections(); }));
	const client = stdioClient(t, { XYOPS_BASE_URL: 'http://127.0.0.1:' + backend.address().port, XYOPS_API_KEY: 'fixture-key', XYOPS_RETRIES: '4' }, ['mcp', 'stdio', '--verbose', '--debug', '--read-only']);
	assert.deepEqual((await client.initialize()).result.capabilities.tools, { listChanged: false });
	const listing = await client.request('tools/list');
	assert.equal(listing.result.tools.length, 28);
	assert.equal((await client.call('get_event', { id: 'fixture' })).result.structuredContent.event.revision, 2);
	assert.equal(calls, 1);
	const rejected = await client.call('run_event', { id: 'fixture' });
	assert.ok(rejected.error || rejected.result.isError);
	assert.equal(calls, 1);
	client.child.stdin.end();
	const [code] = await client.exit;
	assert.equal(code, 0);
	assert.ok(client.lines.every(line => JSON.parse(line).jsonrpc === '2.0'));
	assert.ok(!client.stderr().includes('fixture-key'));
});

test('named HTTP options and local help do not contact xyOps', () => {
	for (const args of [['mcp', 'serve', '--help'], ['mcp', '--help']]) {
		const response = spawnSync(process.execPath, ['index.js', ...args], { encoding: 'utf8', env: { ...process.env, XYOPS_API_KEY: '', XYOPS_BASE_URL: '' } });
		assert.equal(response.status, 0);
		assert.match(response.stdout, /--port 8080/);
	}
	const response = spawnSync(process.execPath, ['index.js', 'mcp', 'serve', '8080'], { encoding: 'utf8' });
	assert.equal(response.status, 1);
	assert.equal(response.stdout, '');
	assert.match(response.stderr, /--port/);
});

for (const { host, urlHost } of [{ host: '127.0.0.1', urlHost: '127.0.0.1' }, { host: '::1', urlHost: '[::1]' }]) {
	test('HTTP CLI starts and shuts down on ' + host, { timeout: 15000 }, async t => {
		// Reserve an available port before launching the actual CLI process. Tool
		// calls use the real SDK with no process-wide API key configured.
		const backend = http.createServer((request, response) => {
			response.setHeader('Content-Type', 'application/json');
			const id = new URL(request.url, 'http://fixture').searchParams.get('id');
			assert.equal(request.headers['x-api-key'], id + '-key');
			response.end(JSON.stringify({ code: 0, event: { id } }));
		});
		await new Promise(resolve => backend.listen(0, '127.0.0.1', resolve));
		t.after(() => new Promise(resolve => { backend.close(resolve); backend.closeAllConnections(); }));
		const reservation = http.createServer();
		try {
			await new Promise((resolve, reject) => {
				reservation.once('error', reject);
				reservation.listen(0, host, resolve);
			});
		}
		catch (err) {
			// Some test hosts have IPv6 disabled. Skip only that explicit case.
			if (host === '::1' && ['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(err.code)) return t.skip('IPv6 loopback unavailable');
			throw err;
		}
		const port = reservation.address().port;
		await new Promise(resolve => reservation.close(resolve));
		const client = stdioClient(t, {
			XYOPS_BASE_URL: 'http://127.0.0.1:' + backend.address().port, XYOPS_API_KEY: '',
			XYOPS_MCP: JSON.stringify({ host: '127.0.0.1' })
		}, ['mcp', 'serve', '--host', host, '--port', String(port), '--read-only']);
		await new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('HTTP startup timeout: ' + client.stderr())), 10000);
			client.child.stderr.on('data', () => {
				if (client.stderr().includes('Listening at ')) { clearTimeout(timer); resolve(); }
			});
			client.exit.then(() => { clearTimeout(timer); reject(new Error('CLI exited before startup: ' + client.stderr())); });
		});
		const url = 'http://' + urlHost + ':' + port + '/mcp';
		assert.ok(client.stderr().includes('Listening at ' + url));
		const listing = await httpRPC(url, 'tools/list', {}, {
			modern: true, headers: { Authorization: 'Bearer fixture-token' }
		});
		assert.equal(listing.result.tools.length, 28);
		assert.equal((await fetch(url)).status, 401);
		// Binding IPv6 must not weaken the Host allowlist.
		const rejectedHost = await new Promise((resolve, reject) => {
			const req = http.get(url, { headers: { Host: 'evil.example', Authorization: 'Bearer fixture-key' } }, response => {
				response.resume();
				resolve(response.statusCode);
			});
			req.on('error', reject);
		});
		assert.equal(rejectedHost, 403);
		const replies = await Promise.all(['first', 'second'].map((id, index) => httpRPC(url, 'tools/call', {
			name: 'get_event', arguments: { id }
		}, { modern: !!index, headers: { Authorization: 'Bearer ' + id + '-key' } })));
		assert.deepEqual(replies.map(reply => reply.result.structuredContent.event.id), ['first', 'second']);
		assert.equal(client.child.kill('SIGTERM'), true);
		const [code, signal] = await client.exit;
		if (process.platform === 'win32') {
			// Windows force-terminates a child sent SIGTERM, without running its
			// signal handler. Node reports signal termination, not exit code 0.
			assert.equal(code, null);
			assert.equal(signal, 'SIGTERM');
		}
		else {
			// POSIX delivers SIGTERM to the CLI's graceful shutdown handler.
			assert.equal(code, 0);
			assert.equal(signal, null);
		}
		assert.deepEqual(client.lines, []);
	});
}

test('ticket and monitoring tools use real SDK routes and validated STDIO inputs', async t => {
	const requests = [];
	const backend = http.createServer((request, response) => {
		let body = '';
		request.on('data', chunk => { body += chunk; });
		request.on('end', () => {
			const url = new URL(request.url, 'http://fixture');
			const name = url.pathname.split('/')[3];
			const params = body ? JSON.parse(body) : Object.fromEntries(url.searchParams);
			requests.push({ name, method: request.method, params });
			assert.equal(request.headers['x-api-key'], 'fixture-key');
			assert.match(request.headers['user-agent'], /xyOps MCP/);
			let result = { code: 0 };
			switch (name) {
				case 'create_ticket':
				case 'update_ticket':
				case 'add_ticket_change':
					result.ticket = { id: 't1', num: 1, subject: 'Test', status: params.status || 'open', changes: params.change ? [{ ...params.change, id: 'c1', username: 'fixture-key', date: 123 }] : [] };
					break;
				case 'delete_ticket': break;
				case 'create_snapshot':
				case 'create_group_snapshot': result.id = 'sn1'; break;
				case 'get_active_servers': result.rows = [{ id: 's1', hostname: 'worker', groups: ['main'], enabled: true }]; result.list = { length: 1 }; break;
				case 'search_alerts':
				case 'search_snapshots': result.rows = [{ id: 'record1' }]; result.list = { length: 1 }; break;
				default: result = { code: 'test', description: 'Unexpected route ' + name };
			}
			response.setHeader('Content-Type', 'application/json');
			response.end(JSON.stringify(result));
		});
	});
	await new Promise(resolve => backend.listen(0, '127.0.0.1', resolve));
	t.after(() => new Promise(resolve => { backend.close(resolve); backend.closeAllConnections(); }));
	const client = stdioClient(t, { XYOPS_BASE_URL: 'http://127.0.0.1:' + backend.address().port, XYOPS_API_KEY: 'fixture-key', XYOPS_MCP: '{}' });
	await client.initialize();
	const listing = await client.request('tools/list');
	assert.equal(listing.result.tools.length, 59);
	const invoke = async (name, args) => {
		const reply = await client.call(name, args);
		assert.ok(reply.result && !reply.result.isError, JSON.stringify(reply));
		return reply.result.structuredContent;
	};
	assert.equal((await invoke('create_ticket', { ticket: { subject: 'Test', body: '**Markdown**' } })).ticket.id, 't1');
	assert.deepEqual(requests.at(-1), { name: 'create_ticket', method: 'POST', params: { subject: 'Test', body: '**Markdown**' } });
	await invoke('update_ticket', { id: 't1', changes: { status: 'closed', assignees: [] } });
	assert.deepEqual(requests.at(-1).params, { id: 't1', status: 'closed', assignees: [] });
	assert.equal((await invoke('comment_ticket', { id: 't1', body: 'Comment' })).comment.username, 'fixture-key');
	assert.deepEqual(requests.at(-1).params, { id: 't1', change: { type: 'comment', body: 'Comment' } });
	assert.equal((await invoke('delete_ticket', { id: 't1' })).deleted, true);
	await invoke('search_alerts', { query: 'active:true server:s1', limit: 2 });
	assert.deepEqual(requests.at(-1), { name: 'search_alerts', method: 'GET', params: { query: 'active:true server:s1', offset: '0', limit: '2', sort_by: '_id', sort_dir: '-1' } });
	await invoke('search_snapshots', {});
	assert.ok(!('verbose' in requests.at(-1).params));
	await invoke('search_snapshots', { verbose: true, limit: 1 });
	assert.equal(requests.at(-1).params.verbose, '1');
	assert.equal((await invoke('list_servers', { group: 'main' })).rows[0].id, 's1');
	await invoke('take_snapshot', { server: 's1' });
	assert.deepEqual(requests.at(-1), { name: 'create_snapshot', method: 'POST', params: { server: 's1' } });
	await invoke('take_snapshot', { group: 'main' });
	assert.deepEqual(requests.at(-1), { name: 'create_group_snapshot', method: 'POST', params: { group: 'main' } });
	
	// Validate through the registered protocol schema as well as the registry.
	const count = requests.length;
	for (const [name, args] of [
		['take_snapshot', {}], ['take_snapshot', { server: 's1', group: 'main' }],
		['create_ticket', { ticket: { subject: 'Test', username: 'admin' } }],
		['comment_ticket', { id: 't1', body: ' ' }]
	]) {
		const reply = await client.call(name, args);
		assert.ok(reply.error || reply.result.isError, name);
	}
	assert.equal(requests.length, count);
	client.child.stdin.end();
	assert.equal((await client.exit)[0], 0);
});

test('definition tools use exact IDs and the caller key through the real SDK', async t => {
	const definitions = {
		plugin: { title: 'Queue collector', type: 'monitor', enabled: false, command: '/bin/sh', script: 'echo 0', groups: ['mail'] },
		monitor: { title: 'Queue length', source: 'commands.queue', data_type: 'integer', groups: ['mail'] },
		alert: { title: 'Queue too long', expression: 'monitors.queue > 10', message: 'Queue is too long', enabled: false, groups: ['mail'] },
		group: { title: 'Mail servers' },
		tag: { title: 'Needs Review', icon: 'flag' },
		web_hook: {
			title: 'Operations Web Hook', enabled: false, method: 'POST', url: 'https://example.test/private-token',
			headers: [{ name: 'Authorization', value: 'private-header' }], body: 'private-body'
		},
		channel: { title: 'Operations Channel', users: ['operator'], email: 'ops@example.test', web_hook: 'ops_hook' }
	};
	const requests = [];
	const backend = http.createServer(async (request, response) => {
		let body = '';
		for await (const chunk of request) body += chunk;
		const url = new URL(request.url, 'http://fixture');
		const name = url.pathname.split('/')[3];
		const params = body ? JSON.parse(body) : Object.fromEntries(url.searchParams);
		const key = request.headers['x-api-key'];
		requests.push({ name, params, key });
		const split = name.indexOf('_');
		const verb = name.slice(0, split);
		const kind = name.slice(split + 1);
		const record = { ...definitions[kind.replace(/s$/, '')], id: params.id || 'exact_id', revision: 2, notes: 'Full definition' };
		let result = { code: 0 };
		if (key === 'restricted-key' && verb !== 'get') {
			response.statusCode = 403;
			result = { code: 'access', description: 'Permission denied' };
		}
		else if (name === 'test_monitor') result.value = 0;
		else if (name === 'test_alert') Object.assign(result, { result: false, message: params.message });
		else if (verb === 'get' && kind.endsWith('s')) result.rows = [record, { id: 'other_id', title: 'Other' }];
		else if (verb === 'get' || verb === 'create') result[kind] = record;
		response.setHeader('Content-Type', 'application/json');
		response.end(JSON.stringify(result));
	});
	await new Promise(resolve => backend.listen(0, '127.0.0.1', resolve));
	t.after(() => new Promise(resolve => { backend.close(resolve); backend.closeAllConnections(); }));
	const connect = async key => {
		const client = stdioClient(t, { XYOPS_BASE_URL: 'http://127.0.0.1:' + backend.address().port, XYOPS_API_KEY: key, XYOPS_MCP: '{}' });
		await client.initialize();
		return client;
	};
	const client = await connect('editor-key');
	const restricted = await connect('restricted-key');
	const invoke = async (name, args) => {
		const reply = await client.call(name, args);
		assert.ok(reply.result && !reply.result.isError, JSON.stringify(reply));
		assert.deepEqual(JSON.parse(reply.result.content[0].text), reply.result.structuredContent);
		return reply.result.structuredContent;
	};
	const denied = async (name, args) => {
		const { result } = await restricted.call(name, args);
		assert.equal(result.isError, true, name);
		assert.equal(result.content[0].text, 'Permission denied');
		assert.equal(requests.at(-1).key, 'restricted-key');
	};
	
	for (const [kind, definition] of Object.entries(definitions)) {
		const id = 'exact_id';
		const listing = await invoke('list_' + kind + 's', { title: definition.title.toUpperCase(), limit: 1 });
		assert.equal(listing.total, 1);
		assert.equal(listing.rows[0].id, id);
		assert.ok(!('notes' in listing.rows[0]));
		const read = await invoke('get_' + kind, { id, fields: ['notes'] });
		assert.deepEqual(read[kind], { id, revision: 2, notes: 'Full definition' });
		const create = { [kind]: definition };
		const created = await invoke('create_' + kind, create);
		assert.equal(created[kind].id, id);
		assert.equal(requests.at(-1).key, 'editor-key');
		if (kind === 'plugin') assert.deepEqual(requests.at(-1).params, { format: 'text', quick: false, ...definition });
		if (kind === 'group') assert.equal(requests.at(-1).params.hostname_match, '(?!)');
		if (kind === 'channel') assert.deepEqual(requests.at(-1).params, { enabled: true, ...definition });
		if (kind === 'web_hook') {
			assert.deepEqual(requests.at(-1).params, definition);
			assert.deepEqual(created.web_hook, { id, revision: 2, title: definition.title, enabled: false });
			assert.deepEqual(await invoke('get_web_hook', { id }), {
				web_hook: { id, revision: 2, title: definition.title, enabled: false, notes: 'Full definition', method: 'POST' }
			});
		}
		await denied('create_' + kind, create);
		
		const update = 'update_' + kind;
		const remove = 'delete_' + kind;
		let changes = { notes: '' };
		if (kind === 'web_hook') changes = { headers: [], body: '' };
		if (kind === 'channel') changes = { users: [], email: '', web_hook: '', run_event: '', enabled: false };
		const stale = await client.call(update, { id, revision: 1, changes });
		assert.equal(stale.result.isError, true);
		assert.match(stale.result.content[0].text, /Revision mismatch/);
		assert.equal(requests.at(-1).name, 'get_' + kind);
		assert.deepEqual(await invoke(update, { id, revision: 2, changes }), { id, updated: true });
		assert.deepEqual(requests.at(-1), { name: update, params: { id, ...changes }, key: 'editor-key' });
		await denied(update, { id, revision: 2, changes });
		assert.deepEqual(requests.at(-1).params, { id, ...changes });
		assert.deepEqual(await invoke(remove, { id }), { id, deleted: true });
		assert.deepEqual(requests.at(-1), { name: remove, params: { id }, key: 'editor-key' });
		await denied(remove, { id });
		assert.deepEqual(requests.at(-1).params, { id });
		
		// Invalid selectors and attempts to replace the ID inside a patch never reach xyOps.
		const count = requests.length;
		for (const [name, args] of [[update, { id, changes: { id: 'other_id', ...changes } }], [remove, { id: 'Display Title' }]]) {
			const reply = await client.call(name, args);
			assert.ok(reply.error || reply.result.isError, name);
		}
		assert.equal(requests.length, count);
	}
	
	const count = requests.length;
	for (const [name, args] of [
		['get_web_hook', { id: 'exact_id', fields: ['url', 'headers', 'body'] }],
		['update_web_hook', { id: 'exact_id', changes: { headers: [{ name: 'Bad Name', value: 'test' }] } }],
		['update_web_hook', { id: 'exact_id', changes: { url: 'file:///test' } }],
		['update_channel', { id: 'exact_id', changes: { users: 'operator' } }]
	]) {
		const reply = await client.call(name, args);
		assert.ok(reply.error || reply.result.isError, name);
	}
	assert.equal(requests.length, count);
	
	const assignment = { id: 'server1', groups: ['existing', 'mail'] };
	await invoke('set_server_groups', assignment);
	assert.deepEqual(requests.at(-1), { name: 'update_server', params: { ...assignment, autoGroup: false }, key: 'editor-key' });
	await denied('set_server_groups', assignment);
	for (const [name, args, expected] of [
		['test_monitor', { server: 'server1', source: 'commands.queue', data_type: 'integer' }, { value: 0 }],
		['test_alert', { server: 'server1', expression: 'monitors.queue > 10', message: 'Queue is too long' }, { result: false, message: 'Queue is too long' }]
	]) {
		assert.deepEqual(await invoke(name, args), expected);
		assert.deepEqual(requests.at(-1), { name, params: args, key: 'editor-key' });
		await denied(name, args);
	}
});

test('lookup tools project safe summaries, page active jobs upstream and respect tag creation privileges', async t => {
	const requests = [];
	const job = { id: 'j1', event: 'e1', category: 'c1', state: 'queued', position: 2 };
	const rows = {
		get_tags: [{ id: 'urgent', title: 'Urgent', icon: 'flag', username: 'admin' }, { id: 'normal', title: 'Normal' }],
		get_web_hooks: [{ id: 'hook1', title: 'Alerts Hook', enabled: true, url: 'https://example.test/token', headers: [{ name: 'Authorization', value: 'private' }], body: 'private body' }],
		get_channels: [{ id: 'channel1', title: 'Ops Alerts', enabled: false, email: ['private@example.test'], users: ['private'], web_hook: 'hook1', run_event: 'e1' }],
		get_active_jobs: [{ ...job, params: { password: 'private' }, env: { TOKEN: 'private' }, log_file: 'internal', secrets: ['private'] }]
	};
	const backend = http.createServer(async (request, response) => {
		let body = '';
		for await (const chunk of request) body += chunk;
		const url = new URL(request.url, 'http://fixture');
		const path = url.pathname;
		const name = path.split('/')[3];
		const params = body ? JSON.parse(body) : Object.fromEntries(url.searchParams);
		const key = request.headers['x-api-key'];
		requests.push({ path, method: request.method, params, key });
		let result;
		if (name === 'create_tag' && key === 'editor-key') result = { code: 0, tag: { ...params, id: params.id || 'generated_tag', username: 'admin' } };
		else if (name === 'create_tag') {
			response.statusCode = 403;
			result = { code: 'access', description: 'Permission denied' };
		}
		else result = { code: 0, rows: rows[name], list: { length: name === 'get_active_jobs' ? 7 : rows[name].length } };
		response.setHeader('Content-Type', 'application/json');
		response.end(JSON.stringify(result));
	});
	await new Promise(resolve => backend.listen(0, '127.0.0.1', resolve));
	t.after(() => new Promise(resolve => { backend.close(resolve); backend.closeAllConnections(); }));
	const env = { XYOPS_BASE_URL: 'http://127.0.0.1:' + backend.address().port, XYOPS_MCP: '{"max_page_size":2}' };
	const client = stdioClient(t, { ...env, XYOPS_API_KEY: 'editor-key' });
	await client.initialize();
	const invoke = async (name, args) => {
		const { result } = await client.call(name, args);
		assert.ok(result && !result.isError, name);
		assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
		return result.structuredContent;
	};
	
	assert.deepEqual(await invoke('list_tags', { offset: 1, limit: 1 }), {
		rows: [{ id: 'urgent', title: 'Urgent', icon: 'flag' }], total: 2, offset: 1, limit: 1
	});
	assert.deepEqual((await invoke('list_web_hooks', { title: 'ALERTS' })).rows, [{ id: 'hook1', title: 'Alerts Hook', enabled: true }]);
	assert.deepEqual((await invoke('list_channels', { title: 'OPS' })).rows, [{ id: 'channel1', title: 'Ops Alerts', enabled: false }]);
	assert.deepEqual(await invoke('list_active_jobs', { state: 'queued', event: 'e1', category: 'c1', offset: 2, limit: 10 }), {
		rows: [job], total: 7, offset: 2, limit: 2
	});
	assert.deepEqual(requests.at(-1), {
		path: '/api/app/get_active_jobs/v1', method: 'GET', key: 'editor-key',
		params: { state: 'queued', event: 'e1', category: 'c1', offset: '2', limit: '2' }
	});
	
	const tag = { title: 'Follow up', icon: 'flag', notes: 'Check tomorrow' };
	assert.deepEqual(await invoke('create_tag', { tag }), { tag: { id: 'generated_tag', title: tag.title, icon: tag.icon } });
	assert.deepEqual(requests.at(-1), { path: '/api/app/create_tag/v1', method: 'POST', params: tag, key: 'editor-key' });
	const restricted = stdioClient(t, { ...env, XYOPS_API_KEY: 'restricted-key' });
	await restricted.initialize();
	const denied = await restricted.call('create_tag', { tag });
	assert.equal(denied.result.isError, true);
	assert.match(denied.result.content[0].text, /Permission denied/);
	assert.equal(requests.at(-1).key, 'restricted-key');
	
	// Lookup callers cannot request extra fields or pass arbitrary job criteria.
	const count = requests.length;
	for (const [name, args] of [
		['list_web_hooks', { fields: ['headers'] }], ['list_channels', { fields: ['email'] }],
		['list_active_jobs', { state: 'complete' }], ['list_active_jobs', { env: {} }],
		['create_tag', { tag: { title: ' ', username: 'admin' } }]
	]) {
		const reply = await client.call(name, args);
		assert.ok(reply.error || reply.result.isError, name);
	}
	assert.equal(requests.length, count);
});

test('job output tools use real SDK downloads, gzip, byte pages and read-only STDIO', async t => {
	const { gzipSync } = require('node:zlib');
	const text = 'abc😀é\n' + 'Archived output\n'.repeat(10000);
	const requests = [];
	const backend = http.createServer((request, response) => {
		const url = new URL(request.url, 'http://fixture');
		const name = url.pathname.split('/')[3];
		const id = url.searchParams.get('id');
		requests.push({ name, id });
		assert.equal(request.headers['x-api-key'], 'fixture-key');
		if (name === 'get_job_log') {
			if (id === 'empty') { response.writeHead(204); response.end(); return; }
			if (id === 'denied') { response.writeHead(403); response.end('Permission denied '.repeat(100)); return; }
			response.setHeader('Content-Type', 'text/plain');
			if (id === 'plain') { response.end('plain output'); return; }
			response.setHeader('Content-Encoding', 'gzip');
			response.end(id === 'broken' ? 'not gzip' : gzipSync(text));
			return;
		}
		response.setHeader('Content-Type', 'application/json');
		if (name === 'tail_live_job_log') {
			// This API accepts POST JSON. Collect the body to check the SDK route.
			let body = '';
			request.on('data', chunk => { body += chunk; });
			request.on('end', () => {
				assert.deepEqual(JSON.parse(body), { id: 'running', bytes: 32768 });
				response.end(JSON.stringify({ code: 0, text: 'live output' }));
			});
			return;
		}
		const job = id === 'parent' ? { id, type: 'workflow', final: true, workflow: { jobs: { node: [{ id: 'child' }] } } } : { id, final: id !== 'running', output: 'child output', data: { answer: 42 } };
		response.end(JSON.stringify({ code: 0, token: 'private-token', job }));
	});
	await new Promise(resolve => backend.listen(0, '127.0.0.1', resolve));
	t.after(() => new Promise(resolve => { backend.close(resolve); backend.closeAllConnections(); }));
	const client = stdioClient(t, {
		XYOPS_BASE_URL: 'http://127.0.0.1:' + backend.address().port, XYOPS_API_KEY: 'fixture-key', XYOPS_MCP: '{}'
	}, ['mcp', 'stdio', '--read-only']);
	await client.initialize();
	async function invoke(name, args) {
		const reply = await client.call(name, args);
		assert.ok(reply.result && !reply.result.isError, JSON.stringify(reply));
		return reply.result.structuredContent;
	}
	const first = await invoke('get_job_log', { id: 'archive', max_bytes: 4 });
	assert.deepEqual(first, { id: 'archive', text: 'abc', offset: 0, next_offset: 3, truncated: true });
	const second = await invoke('get_job_log', { id: 'archive', offset: first.next_offset, max_bytes: 4 });
	assert.equal(second.text, '😀');
	assert.equal(second.next_offset, 7);
	const complete = await invoke('get_job_log', { id: 'archive', max_bytes: 262144 });
	assert.equal(complete.text, text);
	assert.equal(complete.truncated, false);
	assert.equal(complete.next_offset, Buffer.byteLength(text));
	assert.equal((await invoke('get_job_log', { id: 'archive', offset: complete.next_offset })).text, '');
	assert.equal((await invoke('get_job_log', { id: 'plain' })).text, 'plain output');
	assert.equal((await invoke('get_job_log', { id: 'empty' })).text, '');
	for (const id of ['denied', 'broken']) {
		const reply = await client.call('get_job_log', { id, max_bytes: 4 });
		assert.equal(reply.result.isError, true, id);
	}
	const tail = await invoke('tail_job_log', { id: 'running' });
	assert.equal(tail.text, 'live output');
	assert.equal(tail.final, false);
	const workflow = await invoke('get_workflow_job_outputs', { id: 'parent' });
	assert.equal(workflow.rows[0].output, 'child output');
	assert.deepEqual(workflow.rows[0].data, { answer: 42 });
	assert.ok(!JSON.stringify(workflow).includes('private-token'));
	assert.deepEqual(requests.slice(-2), [{ name: 'get_job', id: 'parent' }, { name: 'get_job', id: 'child' }]);
	client.child.stdin.end();
	assert.equal((await client.exit)[0], 0);
});

test('cancelling a log download closes its upstream socket and permits clean shutdown', { timeout: 10000 }, async t => {
	let started;
	const starting = new Promise(resolve => { started = resolve; });
	let closed;
	const closing = new Promise(resolve => { closed = resolve; });
	const backend = http.createServer((request, response) => {
		response.on('close', closed);
		response.writeHead(200, { 'Content-Type': 'text/plain' });
		response.write('Still downloading\n');
		started();
	});
	await new Promise(resolve => backend.listen(0, '127.0.0.1', resolve));
	t.after(() => new Promise(resolve => { backend.close(resolve); backend.closeAllConnections(); }));
	const client = stdioClient(t, {
		XYOPS_BASE_URL: 'http://127.0.0.1:' + backend.address().port, XYOPS_API_KEY: 'fixture-key', XYOPS_MCP: '{}'
	});
	await client.initialize();
	// Write a known request ID directly so cancellation targets the exact
	// invocation without adding a pending call to the small test client.
	client.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 999, method: 'tools/call', params: {
		name: 'get_job_log', arguments: { id: 'large' }
	} }) + '\n');
	await starting;
	client.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 999 } }) + '\n');
	await closing;
	client.child.stdin.end();
	assert.equal((await client.exit)[0], 0);
});
