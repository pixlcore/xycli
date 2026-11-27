const S = require('../schemas.js');

const filters = {
	event: S.id, category: S.id, server: S.id,
	state: { type: 'string', enum: ['queued', 'start_delay', 'retry_delay', 'ready', 'starting', 'active', 'finishing'] }
};

exports.describe = () => S.describe('list_active_jobs', 'List active jobs, including queued and delayed jobs, newest start time first. Filter by state or exact event, category and server IDs. xyOps applies the API key\'s category and group restrictions.', {
	...S.pagination, ...filters
});

exports.run = async function(args, context) {
	const { offset, limit } = S.page(args, context);
	// Let xyOps apply filters and permissions before paging. Pick summary fields
	// because active records also hold scripts, environment variables and job data.
	const data = await context.callAPI('get_active_jobs', { ...S.pick(args, Object.keys(filters)), offset, limit });
	const fields = ['id', 'event', 'title', 'type', 'category', 'server', 'state', 'started', 'progress', 'position', 'until'];
	return { rows: data.rows.map(job => S.pick(job, fields)), total: data.list.length, offset, limit };
};
