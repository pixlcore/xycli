const S = require('./schemas.js');

module.exports = function definitionTools({ name, label, properties, required, createOnly, defaults, summaryFields, readFields }) {
	const getAPI = 'get_' + name;
	// For definitions with sensitive fields, use the same allowlist for field
	// selection and the default response. A field selector cannot bypass it.
	const fieldSelector = readFields ? { ...S.strings, items: { type: 'string', enum: readFields } } : S.strings;
	
	return [
		{
			describe: () => S.describe(getAPI, `Read a ${label} by exact ID. Use fields to select which properties to return.`, { id: S.id, fields: fieldSelector }, ['id']),
			async run({ id, fields }, context) {
				const data = await context.callAPI(getAPI, { id });
				const record = readFields ? S.pick(data[name], readFields) : data[name];
				return { [name]: fields ? S.pick(record, ['id', 'revision', ...fields]) : record };
			}
		},
		{
			describe: () => S.describe('create_' + name, `Create a ${label} and return a summary.`, {
				[name]: S.input({ id: S.id, ...properties, ...createOnly }, required)
			}, [name], false),
			async run(args, context) {
				const data = await context.callAPI('create_' + name, { ...defaults?.(args[name]), ...args[name] });
				return { [name]: S.pick(data[name], summaryFields) };
			}
		},
		{
			describe: () => S.describe('update_' + name, `Update a ${label} by exact ID. Omitted fields are preserved and supplied arrays replace their saved values. Optionally check the revision before writing.`, {
				id: S.id,
				revision: { type: 'integer', minimum: 1, description: 'Expected revision from the get tool. Checked before the update request.' },
				changes: { ...S.input(properties), minProperties: 1 }
			}, ['id', 'changes'], false),
			async run({ id, revision, changes }, context) {
				// xyOps increments these revisions but has no atomic revision precondition.
				// Check the caller's revision when supplied, then send only the patch.
				if (revision !== undefined) {
					const data = await context.callAPI(getAPI, { id });
					if (data[name].revision !== revision) throw new Error(`Revision mismatch for ${label} ${id}. Read the current definition before updating.`);
				}
				await context.callAPI('update_' + name, { ...changes, id });
				return { id, updated: true };
			}
		},
		{
			describe: () => S.describe('delete_' + name, `Delete a ${label} by exact ID.`, { id: S.id }, ['id'], false),
			async run({ id }, context) {
				await context.callAPI('delete_' + name, { id });
				return { id, deleted: true };
			}
		}
	];
};
