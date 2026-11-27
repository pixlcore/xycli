const S = require('../schemas.js');
const definitionTools = require('../definition-tools.js');

const tagFields = ['id', 'title', 'icon'];
const destinationFields = ['id', 'title', 'enabled'];
const common = { title: { ...S.text, pattern: '\\S' }, icon: S.text, notes: S.text };
const bool = { type: 'boolean' };
const nonnegative = { type: 'integer', minimum: 0 };
const optionalId = { ...S.text, pattern: '^[a-z0-9_]*$', description: 'Exact xyOps ID, or an empty string to clear the link.' };

const channelProperties = {
	...common, enabled: bool,
	users: { type: 'array', items: { ...S.text, pattern: '^\\S+$' }, description: 'Subscribed usernames. Replaces the entire list on update.' },
	email: { ...S.text, description: 'Comma-separated email addresses, or an empty string to clear them.' },
	web_hook: optionalId, run_event: optionalId,
	sound: { ...S.text, pattern: '^(?:[a-zA-Z0-9_.-]+\\.[mM][pP]3)?$', description: 'MP3 filename, or an empty string to clear it.' },
	max_per_day: { ...nonnegative, description: 'Daily notification limit. Use 0 for unlimited.' }
};

const webHookProperties = {
	...common, enabled: bool,
	url: { ...S.text, pattern: '^(?:[hH][tT][tT][pP][sS]?://\\S|\\{\\{)', description: 'HTTP(S) URL or an xyOps URL template.' },
	method: { ...S.text, pattern: '^[A-Z]+$', description: 'HTTP method in uppercase, such as GET or POST.' },
	headers: {
		type: 'array', description: 'HTTP request headers. Replaces the entire list on update.',
		items: S.input({
			name: { ...S.text, pattern: "^[A-Za-z0-9!#$%&'*+.^_`|~-]+$" },
			value: { ...S.text, pattern: '^[\\t\\x20-\\x7E\\x80-\\xFF]*$' }
		}, ['name', 'value'])
	},
	body: { ...S.text, description: 'Request body template, or an empty string to clear it.' },
	timeout: { ...nonnegative, description: 'Request timeout in seconds.' },
	retries: { ...nonnegative, maximum: 999 }, follow: bool, ssl_cert_bypass: bool,
	max_per_day: { ...nonnegative, maximum: 9999999, description: 'Daily request limit. Use 0 for unlimited.' }
};

function listTool(collection, description, fields) {
	return {
		describe: () => S.describe('list_' + collection, description + ' Title matches a case-insensitive substring.', { ...S.pagination, title: S.text }),
		async run(args, context) {
			const { rows } = await context.callAPI('get_' + collection);
			const title = args.title?.toLowerCase();
			const matches = rows.filter(row => !title || (row.title || '').toLowerCase().includes(title))
				.sort((a, b) => a.id.localeCompare(b.id));
			const { offset, limit } = S.page(args, context);
			
			// The API returns full records. Only expose the fields needed for discovery,
			// since destinations can contain credentials and recipient information.
			return { rows: matches.slice(offset, offset + limit).map(row => S.pick(row, fields)), total: matches.length, offset, limit };
		}
	};
}

module.exports = [
	listTool('tags', 'Find tag IDs for events, jobs and tickets.', tagFields),
	listTool('web_hooks', 'Find existing Web Hook IDs for actions. Returns ID, title and enabled status.', destinationFields),
	listTool('channels', 'Find existing notification Channel IDs for actions. Returns ID, title and enabled status.', destinationFields),
	...definitionTools({
		name: 'tag', label: 'tag', properties: common, required: ['title'],
		summaryFields: tagFields, readFields: [...tagFields, 'notes', 'revision']
	}),
	...definitionTools({
		name: 'web_hook', label: 'Web Hook', properties: webHookProperties,
		required: ['title', 'url', 'method'], summaryFields: [...destinationFields, 'revision'],
		// URLs, headers and bodies can contain credentials. Accept them on writes
		// while keeping them out of both create responses and detail responses.
		readFields: ['id', 'title', 'enabled', 'icon', 'notes', 'revision', 'method', 'timeout', 'retries', 'follow', 'ssl_cert_bypass', 'max_per_day']
	}),
	...definitionTools({
		name: 'channel', label: 'notification Channel', properties: channelProperties,
		required: ['title'], defaults: () => ({ enabled: true, users: [] }),
		summaryFields: [...destinationFields, 'revision'], readFields: ['id', 'revision', ...Object.keys(channelProperties)]
	})
];
