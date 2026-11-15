const S = require('../schemas.js');

exports.describe = () => S.describe('get_job', 'Inspect a running or completed job. Returns status, completion details, output data and inline console output. Use get_job_log for completed archived logs, tail_job_log for live console text, and get_workflow_job_outputs for child results. Optional fields selects additional job properties. Download tokens are not returned.', { id: S.id, fields: S.strings }, ['id']);

exports.run = async function(args, context) {
	const { job } = await context.callAPI('get_job', { id: args.id });
	return { job: S.pick(job, args.fields ? [...new Set(['id', 'state', 'final', ...args.fields])] : ['id', 'event', 'title', 'state', 'final', 'code', 'description', 'started', 'completed', 'elapsed', 'progress', 'data', 'output']) };
};
