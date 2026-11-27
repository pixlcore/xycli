const S = require('../schemas.js');

const tagFields = ['id', 'title', 'icon'];
const destinationFields = ['id', 'title', 'enabled'];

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
	{
		describe: () => S.describe('create_tag', 'Create a tag. Supply a title and optionally an ID, icon or notes. Use list_tags to find existing tags. Requires create_tags.', {
			tag: S.input({ id: S.id, title: { ...S.text, pattern: '\\S' }, icon: S.text, notes: S.text }, ['title'])
		}, ['tag'], false),
		async run({ tag }, context) {
			// The API enforces create_tags and generates an ID when one is omitted.
			const data = await context.callAPI('create_tag', tag);
			return { tag: S.pick(data.tag, tagFields) };
		}
	}
];
