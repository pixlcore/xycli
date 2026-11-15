// Shared output bounds. Keep log transport details outside the tool catalog.
const { Writable } = require('node:stream');

const maxBytes = { type: 'integer', minimum: 4, maximum: 262144, default: 32768, description: 'Maximum UTF-8 bytes of text to return (4 - 262144).' };
const offset = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 262145, default: 0, description: 'Byte offset in the uncompressed log. Use next_offset from the previous response.' };

function prefix(buffer, bytes) {
	// Leave a partial UTF-8 character for the next page rather than replacing it.
	let end = Math.min(buffer.length, bytes);
	if (end < buffer.length) {
		let lead = end;
		while (lead > 0 && (buffer[lead] & 0xc0) === 0x80) lead--;
		const value = buffer[lead];
		const width = value >= 0xc2 && value <= 0xdf ? 2 : (value >= 0xe0 && value <= 0xef ? 3 : (value >= 0xf0 && value <= 0xf4 ? 4 : 0));
		if (lead < end && width && lead + width > end) end = lead;
	}
	return buffer.subarray(0, end);
}

function textOutput(text, bytes) {
	const buffer = Buffer.from(text || '', 'utf8');
	const output = prefix(buffer, bytes);
	return { text: output.toString('utf8'), truncated: buffer.length > output.length };
}

async function download(api, id, start, bytes, options) {
	const chunks = [];
	let received = 0;
	let clipped = false;
	let status;
	
	// The SDK decompresses archived logs before writing here. Retain only the
	// requested range plus one lookahead byte, even for very large log files.
	const sink = new Writable({ write(chunk, encoding, callback) {
		const end = Math.min(chunk.length, start + bytes + 1 - received);
		const begin = Math.max(0, start - received);
		if (end > begin) chunks.push(Buffer.from(chunk.subarray(begin, end)));
		received += chunk.length;
		
		// Stop downloading as soon as we can prove another page exists. Only a
		// successful HTTP response may turn this deliberate stop into a result.
		// A Writable error lets the SDK clean up its socket and request timers.
		if (received > start + bytes) {
			clipped = true;
			return callback(new Error('MCP log range complete.'));
		}
		callback();
	} });
	sink.on('error', () => {});
	
	// Cancel through the Writable error path as well, so the request library
	// releases its download socket and timers. Wait until the SDK attaches the
	// source pipe before destroying the sink, including for an empty response.
	const { signal, ...requestOptions } = options;
	let piped = false;
	const cancel = () => { if (piped) sink.destroy(new Error('Request cancelled while reading the job log.')); };
	sink.once('pipe', () => {
		piped = true;
		if (signal?.aborted) cancel();
	});
	signal?.addEventListener('abort', cancel, { once: true });
	
	try {
		const response = await api.get_job_log({ id }, {
			...requestOptions, download: sink,
			progress(chunk, response) { status = response.statusCode; }
		});
		if (options.signal?.aborted) throw new Error('Request cancelled while reading the job log.');
		if (response?.err && !(clipped && status >= 200 && status < 300)) throw new Error(String(response.err));
		if (!response || (!response.err && !response.resp)) throw new Error('Invalid xyOps log response.');
		
		const buffer = Buffer.concat(chunks);
		const output = prefix(buffer, bytes);
		
		// Offsets count source bytes, even when invalid UTF-8 is displayed using
		// replacement characters that take a different number of encoded bytes.
		return { id, text: output.toString('utf8'), offset: start, next_offset: start + output.length, truncated: clipped };
	}
	finally {
		// The request library does not own caller-supplied Writable streams.
		signal?.removeEventListener('abort', cancel);
		sink.destroy();
	}
}

module.exports = { maxBytes, offset, prefix, textOutput, download };
