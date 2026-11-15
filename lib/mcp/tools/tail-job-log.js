const S = require('../schemas.js');
const O = require('../job-output.js');

exports.describe = () => S.describe('tail_job_log', 'Read recent console output from a running job immediately. Repeat to inspect progress; tails may overlap and are not a lossless stream. Returns job state and bounded text. Once final is true, use get_job_log for the completed log.', {
	id: S.id, max_bytes: O.maxBytes
}, ['id']);

exports.run = async function(args, context) {
	const bytes = args.max_bytes ?? 32768;
	const { text } = await context.callAPI('tail_live_job_log', { id: args.id, bytes });
	// Read state after the tail to handle a job completing between calls. An
	// empty tail alone does not mean the job has finished or produced no log.
	const { job } = await context.callAPI('get_job', { id: args.id });
	// Active job records may omit final instead of explicitly setting false.
	return { ...S.pick(job, ['id', 'state']), final: !!job.final, ...O.textOutput(text, bytes), tail_only: true, requested_bytes: bytes };
};
