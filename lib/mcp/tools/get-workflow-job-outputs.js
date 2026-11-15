const S = require('../schemas.js');
const O = require('../job-output.js');

exports.describe = () => S.describe('get_workflow_job_outputs', 'Inspect direct child jobs of a completed workflow. Returns paginated results, bounded console output and output data. Nested workflows are returned as children; call this tool with their IDs to descend. Each child is read with the caller\'s permissions. Use get_job_log for full child logs.', {
	id: S.id, ...S.pagination,
	max_bytes: { ...O.maxBytes, default: 8192, description: 'Maximum UTF-8 bytes per child console output and per child serialized output data. Defaults to 8192.' }
}, ['id']);

exports.run = async function(args, context) {
	const { job } = await context.callAPI('get_job', { id: args.id });
	if (job.type !== 'workflow' || !job.workflow?.jobs) throw new Error('Job is not a workflow with child job records.');
	if (!job.final) throw new Error('Workflow is still running. Use get_job to inspect its current state.');
	
	// Sort by node and attempt order so pagination stays stable after completion.
	// Keep repeated executions of a node, including retries and multiplexed jobs.
	const children = Object.keys(job.workflow.jobs).sort().flatMap(node => job.workflow.jobs[node].map(stub => ({ node, id: stub.id })));
	const { offset, limit } = S.page(args, context);
	const bytes = args.max_bytes ?? 8192;
	const rows = [];
	for (const child of children.slice(offset, offset + limit)) {
		let subJob;
		try { subJob = (await context.callAPI('get_job', { id: child.id })).job; }
		catch (err) {
			// Missing, expired or inaccessible children should not hide the rest
			// of the page. Never swallow cancellation and continue fetching jobs.
			if (context.signal?.aborted) throw err;
			rows.push({ ...child, error: err.message });
			continue;
		}
		
		const row = { ...S.pick(subJob, ['id', 'title', 'type', 'state', 'final', 'code', 'description', 'started', 'completed', 'elapsed', 'log_file_size']), node: child.node };
		const output = O.textOutput(subJob.output, bytes);
		row.output = output.text;
		row.output_truncated = output.truncated;
		// Large archived logs are not inline. Make their availability explicit
		// without downloading every log or returning shareable token URLs.
		row.log_available = !!(subJob.output || subJob.log_file_size);
		row.log_inline = typeof subJob.output === 'string';
		if (subJob.data !== undefined) {
			const data = O.textOutput(JSON.stringify(subJob.data), bytes);
			row.data_truncated = data.truncated;
			if (data.truncated) row.data_preview = data.text;
			else row.data = subJob.data;
		}
		rows.push(row);
	}
	return { id: args.id, rows, total: children.length, offset, limit, next_offset: offset + rows.length };
};
