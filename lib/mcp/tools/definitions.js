// Core definition tools use the same schemas and API boundary as events.
const S = require('../schemas.js');
const definitionTools = require('../definition-tools.js');

const nonempty = { ...S.text, pattern: '\\S' };
const common = { title: nonempty, icon: S.text, notes: S.text };
const bool = { type: 'boolean' };
const groups = { type: 'array', items: S.id, uniqueItems: true, description: 'Exact server group IDs. An empty list applies to all groups.' };
const pluginType = { type: 'string', enum: ['event', 'monitor', 'action', 'scheduler'] };
const dataType = { type: 'string', enum: ['integer', 'float', 'bytes', 'seconds', 'milliseconds'] };
const monitorExpression = {
	source: { ...nonempty, description: 'JEXL expression evaluated against server monitoring data.' },
	data_type: dataType,
	data_match: { ...S.text, description: 'Optional regular expression to extract a numeric value from text.' }
};
const alertExpression = {
	expression: { ...nonempty, description: 'JEXL expression that evaluates to true when the alert should fire.' },
	message: { ...nonempty, description: 'Alert message template, with optional {{expression}} substitutions.' }
};

function monitoringDefinitionTools({ summary, ...definition }) {
	const { name, label } = definition;
	const fields = ['id', 'title', 'revision', ...summary];
	const pluginFilter = name === 'plugin' ? { type: pluginType } : {};
	
	return [
		{
			describe: () => S.describe('list_' + name + 's', `List ${label} summaries. Title matches a case-insensitive substring.`, {
				...S.pagination, title: S.text, ...pluginFilter
			}),
			async run(args, context) {
				// Page the collection returned for this key, keeping large definitions out of list results.
				const data = await context.callAPI('get_' + name + 's');
				const rows = data.rows.filter(row =>
					(!args.title || row.title.toLowerCase().includes(args.title.toLowerCase())) &&
					(!args.type || row.type === args.type)
				).sort((a, b) => a.id.localeCompare(b.id));
				const { offset, limit } = S.page(args, context);
				return { rows: rows.slice(offset, offset + limit).map(row => S.pick(row, fields)), total: rows.length, offset, limit };
			}
		},
		...definitionTools({ ...definition, summaryFields: fields })
	];
}

module.exports = [
	...monitoringDefinitionTools({
		name: 'plugin', label: 'plugin', summary: ['type', 'enabled', 'groups'],
		properties: {
			...common, enabled: bool, command: nonempty, script: S.text,
			params: { ...S.objects, description: 'Parameter definitions for non-monitor plugins.' },
			groups: { ...groups, description: 'Server group IDs for a monitor plugin. An empty list applies to all groups.' },
			format: { type: 'string', enum: ['text', 'json', 'xml'], description: 'Monitor plugin output format. Defaults to text on creation.' },
			quick: { ...bool, description: 'Also run this monitor plugin every second with QuickMon.' },
			uid: { type: ['string', 'integer'] }, gid: { type: ['string', 'integer'] },
			kill: { type: 'string', enum: ['none', 'parent', 'all'] }, runner: bool
		},
		createOnly: { type: pluginType }, required: ['title', 'type', 'command', 'enabled'],
		defaults: plugin => plugin.type === 'monitor' ? { groups: [], format: 'text', quick: false } : { params: [] }
	}),
	...monitoringDefinitionTools({
		name: 'monitor', label: 'monitor', summary: ['display', 'data_type', 'groups'],
		properties: {
			...common, ...monitorExpression, groups, display: bool, suffix: S.text,
			min_vert_scale: { type: 'number', minimum: 0 }, delta: bool, divide_by_delta: bool,
			delta_min_value: { anyOf: [{ type: 'number' }, { const: false }] }
		},
		required: ['title', 'source', 'data_type'], defaults: () => ({ groups: [], display: true })
	}),
	...monitoringDefinitionTools({
		name: 'alert', label: 'alert definition', summary: ['enabled', 'groups', 'monitor_id'],
		properties: {
			...common, ...alertExpression, groups, enabled: bool, actions: S.objects,
			monitor_id: { ...S.text, pattern: '^[a-z0-9_]*$', description: 'Exact monitor ID, or empty to clear the link.' },
			samples: { type: 'integer', minimum: 1 }, exclusive_actions: bool, limit_jobs: bool, abort_jobs: bool
		},
		required: ['title', 'expression', 'message', 'enabled'], defaults: () => ({ groups: [], actions: [], samples: 1 })
	}),
	...monitoringDefinitionTools({
		name: 'group', label: 'server group', summary: ['hostname_match'],
		properties: {
			...common, hostname_match: { ...nonempty, description: 'Regex for automatic hostname assignment. Use (?!) for manual membership only.' },
			alert_actions: S.objects, max_jobs_per_server: { type: 'integer', minimum: 0 }
		},
		required: ['title'], defaults: () => ({ hostname_match: '(?!)' })
	}),
	{
		describe: () => S.describe('test_monitor', 'Evaluate a monitor expression against the latest saved sample for one server. Requires edit_monitors.', {
			server: S.id, ...monitorExpression
		}, ['server', 'source', 'data_type']),
		async run(args, context) {
			return S.pick(await context.callAPI('test_monitor', args), ['value', 'fail']);
		}
	},
	{
		describe: () => S.describe('test_alert', 'Evaluate an alert expression and render its message against the latest saved sample for one server. Requires edit_alerts.', {
			server: S.id, ...alertExpression
		}, ['server', 'expression', 'message']),
		async run(args, context) {
			return S.pick(await context.callAPI('test_alert', args), ['result', 'message']);
		}
	},
	{
		describe: () => S.describe('set_server_groups', 'Set manual group membership for one exact server ID. Replaces all group memberships and disables automatic hostname assignment. Requires update_servers.', {
			id: S.id, groups: { type: 'array', items: S.id, uniqueItems: true, description: 'Complete list of group IDs to assign to this server.' }
		}, ['id', 'groups'], false),
		async run({ id, groups }, context) {
			await context.callAPI('update_server', { id, groups, autoGroup: false });
			return { id, groups, autoGroup: false };
		}
	}
];
