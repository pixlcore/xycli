const S = require('../schemas.js');
const O = require('../job-output.js');

exports.describe = () => S.describe('get_job_log', 'Read a completed job console log, including archived logs. Returns bounded text and a byte next_offset. Repeat with that offset while truncated is true. Uses API-key permissions; no download tokens are returned.', {
	id: S.id, offset: O.offset, max_bytes: O.maxBytes
}, ['id']);

exports.run = async function(args, context) {
	return context.readJobLog(args.id, args.offset ?? 0, args.max_bytes ?? 32768);
};
