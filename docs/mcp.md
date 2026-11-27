# MCP Server

xyCLI connects AI applications to xyOps through the Model Context Protocol (MCP). Both transports use your normal CLI connection settings. STDIO uses your configured API key; HTTP uses the key supplied by each client. xyOps enforces that key's privileges and resource restrictions on every API operation.

## Quick start

First, if you haven't already done so, follow [Getting started](../README.md#getting-started) to install Node.js and xyCLI, then configure your xyOps connection and API key. Alternatively, use the [Docker image](#running-with-docker), which includes Node.js and xyCLI.

For an application that launches a local MCP process, configure its executable as `xy` and its arguments as `mcp`, `stdio`:

```sh
xy mcp stdio
```

The STDIO server uses your existing xyCLI authentication: the `XYOPS_API_KEY` environment variable or the `api_key` setting in your `cli.json` configuration file. The environment variable takes precedence.

The application launches this command and communicates through its standard streams. stdout contains only MCP messages; diagnostics go to stderr. If the application cannot find `xy`, use the absolute path reported by `which xy` on macOS/Linux or `where xy` on Windows.

For a client that connects over HTTP, start a foreground server like so:

```sh
xy mcp serve --port 8080
```

Connect the client to `http://127.0.0.1:8080/mcp` and configure its `Authorization` header as `Bearer YOUR_XYOPS_API_KEY`. The `mcp` prefix is required, and the port is a named option. Stop the server with Ctrl-C.

MCP requires Node.js 20 or newer. This server supports the [2026-07-28 protocol](https://blog.modelcontextprotocol.io/posts/2026-07-28/) and compatible 2025-era clients over STDIO and stateless Streamable HTTP. Legacy HTTP+SSE endpoints and persistent HTTP sessions are not provided.

## Running with Docker

The general-purpose `ghcr.io/pixlcore/xycli` image starts the MCP HTTP server by default. With Docker installed, this single command supplies all required server settings:

```sh
docker run --rm --init --name xycli-mcp \
	-p 127.0.0.1:8080:8080 \
	-e XYOPS_BASE_URL="https://xyops.example.com" \
	-e XYOPS_MCP='{"allowed_hosts":["localhost","127.0.0.1","[::1]"]}' \
	ghcr.io/pixlcore/xycli:latest
```

Replace `XYOPS_BASE_URL` with your xyOps URL. Connect your MCP client to `http://127.0.0.1:8080/mcp` and configure its `Authorization` header as `Bearer YOUR_XYOPS_API_KEY`. HTTP mode does not need `XYOPS_API_KEY` in the container; each client supplies its own key.

The server listens on `0.0.0.0:8080` inside the container, while the example publishes it only on your host's loopback interface. For network access, configure `allowed_hosts` for the hostname your clients use, publish the appropriate interface, and provide HTTPS through a reverse proxy or the server's TLS options. `allowed_hosts` contains hostnames without port numbers, not the container's bind address.

If xyOps runs on your Docker host, use `http://host.docker.internal:5522` as the base URL. On Linux, also add `--add-host=host.docker.internal:host-gateway`. `localhost` inside the container refers to the container itself.

For **STDIO**, configure your MCP client to launch this command instead:

```sh
docker run --rm --init -i \
	-e XYOPS_BASE_URL="https://xyops.example.com" \
	-e XYOPS_API_KEY="YOUR_XYOPS_API_KEY" \
	ghcr.io/pixlcore/xycli:latest mcp stdio
```

Keep `-i` so the client can write protocol messages to stdin, and omit `-t` so no terminal is allocated. STDIO uses the supplied API key and needs no published port or HTTP Host allowlist.

Arguments after the image name replace the default `mcp serve --host 0.0.0.0 --port 8080` command. For example, append `mcp serve --host 0.0.0.0 --port 8080 --read-only` to the HTTP example for read-only access. The same image runs other CLI commands; see [Docker](../README.md#docker) for file mounts, configuration, and upgrades.

## Testing with MCP Inspector

[MCP Inspector](https://github.com/modelcontextprotocol/inspector) provides a browser interface for browsing tools, inspecting their inputs, and making tool calls.

For **STDIO**, launch Inspector with xyCLI as its server command:

```sh
npx @modelcontextprotocol/inspector xy mcp stdio
```

Inspector launches xyCLI using your existing connection settings and API key. Open the browser URL printed in the terminal (if it doesn't automatically open it for you) and connect to the server.

For **HTTP**, start xyCLI in one terminal:

```sh
xy mcp serve --port 8080
```

Then launch Inspector in another terminal:

```sh
npx @modelcontextprotocol/inspector
```

Open its browser interface and configure the connection:

| Setting | Value |
| --- | --- |
| Transport | Streamable HTTP |
| URL | `http://127.0.0.1:8080/mcp` |
| Custom header name | `Authorization` |
| Custom header value | `Bearer YOUR_XYOPS_API_KEY` |

After connecting with either transport, open the Tools view and try `list_events` or `get_event_options`. Select a tool to inspect its inputs, submit a call, and view the result.

## Authentication and permissions

Configure the upstream URL through your normal CLI JSON file or `XYOPS_BASE_URL`. For STDIO, supply the API key through `api_key` in that file or `XYOPS_API_KEY`, just like the normal CLI. Keep keys in private configuration or environment variables, rather than prompts or command-line arguments.

Each process connects to one configured xyOps installation. HTTP clients supply their own xyOps API keys using `Authorization: Bearer YOUR_XYOPS_API_KEY` on every request. Each tool forwards that client's key to xyOps as `X-API-Key`, including when a tool makes multiple API calls. Concurrent clients keep their credentials and permissions separate.

HTTP mode does not require a server-side API key and never falls back to one. Missing or malformed bearer headers receive HTTP 401. xyOps rejects invalid keys and unauthorized API operations; these failures are returned as MCP tool errors. Tool discovery is local and does not validate the key upstream or filter tools by its privileges.

A key can permit reading and running existing events without granting `create_events`, `edit_events`, or `delete_events`. This is read-and-execute access. For strict read-only access, also omit `run_jobs` and other write privileges. You can additionally restrict MCP itself:

```sh
xy mcp stdio --read-only
xy mcp serve --port 8080 --read-only
```

Read-only mode omits all mutation/execution tools and rejects direct attempts to call them. Tool annotations describe behavior; actual xyOps privileges remain authoritative.

There is no separate MCP authentication token. HTTP clients must support configured authorization headers. OAuth discovery and interactive login are not provided in this version.

## HTTP configuration

Add an `mcp` object to your existing CLI configuration:

```json
{
	"mcp": {
		"host": "127.0.0.1",
		"port": 8080,
		"read_only": false,
		"max_page_size": 100,
		"max_request_bytes": 1048576,
		"max_result_bytes": 1048576
	}
}
```

| Setting | Default | Purpose |
| --- | --- | --- |
| `host` | `127.0.0.1` | Listener address. Override with `--host`. |
| `port` | `8080` | Listener port. Override with `--port`. |
| `allowed_hosts` | `localhost`, `127.0.0.1`, `[::1]` | Accepted Host header hostnames, without port numbers. Enclose IPv6 addresses in brackets. |
| `allowed_origins` | Empty array | Exact allowed browser origins, including scheme and port. Requests without an Origin header are accepted. |
| `read_only` | `false` | Advertise and accept only read tools. |
| `max_page_size` | `100` | Maximum rows per page, from 1 to 100. |
| `max_request_bytes` | `1048576` | Maximum protocol input size. |
| `max_result_bytes` | `1048576` | Maximum serialized tool data size. Oversized results return an explicit error. |
| `tls_cert`, `tls_key` | Unset | PEM certificate and key files for HTTPS. Supply both together. |

Configuration environment values that look like JSON objects or arrays are parsed as JSON, including `XYOPS_MCP`. Scalar settings accept flat environment overrides such as `XYOPS_MCP_PORT`, `XYOPS_MCP_READ_ONLY`, and `XYOPS_MCP_MAX_RESULT_BYTES`. Configure host/origin arrays in the JSON file. Command-line options override environment variables, which override the `mcp` object.

A non-loopback bind requires an explicit `mcp.allowed_hosts` list. Bearer API keys are required on every HTTP request, including loopback connections. Use HTTPS or a trusted reverse proxy providing TLS for network access. A non-loopback HTTP bind does not automatically encrypt traffic. No permissive browser CORS policy is enabled.

For IPv6 loopback, use `xy mcp serve --host ::1 --port 8080` and connect to `http://[::1]:8080/mcp`. The bind address uses no brackets; URLs and `allowed_hosts` entries use brackets.

For direct HTTPS:

```sh
xy mcp serve --port 8443 --tls-cert /path/to/server.crt --tls-key /path/to/server.key
```

This opens only the HTTPS listener. Restart after replacing certificate files. Unknown routes return 404; local files are never served.

## Tools

| Tool | Purpose |
| --- | --- |
| `list_events` | Find events/workflows by title, category, type or enabled state. Returns summaries and revisions. |
| `get_event` | Fetch a definition and revision. Optional `fields` limits returned properties. |
| `get_event_options` | Discover categories, target groups and event plugins. Optional `plugin_id` adds parameter definitions. |
| `create_event` | Create an ordinary event or workflow from an explicit definition. |
| `update_event` | Apply changes using an exact ID and the revision returned by `get_event`. |
| `delete_event` | Delete an event while retaining historical jobs. Active jobs prevent deletion. |
| `run_event` | Launch an enabled event with a manual trigger, optionally supplying parameters and input data. |
| `list_active_jobs` | Find running, queued, and other in-progress jobs by state, event, category or server. Returns job IDs and status summaries. |
| `get_job` | Inspect job state, completion and output. Optional `fields` selects other job properties. |
| `get_job_log` | Read a completed job's console log, including archived logs, in bounded byte ranges. |
| `tail_job_log` | Read recent console output from a running job, along with its current state. |
| `get_workflow_job_outputs` | Inspect paginated direct child results, console output and output data from a completed workflow. |
| `search_jobs` | Search completed jobs with query, pagination and sorting. |
| `create_ticket` | Create a ticket with a subject, Markdown body and optional classification/assignment. |
| `update_ticket` | Apply only supplied fields to a ticket by exact ID. |
| `delete_ticket` | Permanently delete a ticket by exact ID. |
| `comment_ticket` | Append a Markdown comment with the authenticated key as its author. |
| `list_plugins` | Find plugin definitions by title or type, including Monitor Plugins. |
| `get_plugin` | Read a plugin definition and its revision by exact ID. |
| `create_plugin` | Create a plugin definition, including a Monitor Plugin. |
| `update_plugin` | Update selected plugin fields by exact ID, with an optional revision check. |
| `delete_plugin` | Delete a plugin definition by exact ID. |
| `list_monitors` | Find server monitor definitions by title. |
| `get_monitor` | Read a monitor definition and its revision by exact ID. |
| `create_monitor` | Create a server monitor with a source expression and data type. |
| `update_monitor` | Update selected monitor fields by exact ID, with an optional revision check. |
| `delete_monitor` | Delete a monitor definition by exact ID. |
| `list_alerts` | Find alert definitions by title. |
| `get_alert` | Read an alert definition and its revision by exact ID. |
| `create_alert` | Create an alert definition with an expression, message and enabled status. |
| `update_alert` | Update selected alert definition fields by exact ID, with an optional revision check. |
| `delete_alert` | Delete an alert definition by exact ID. |
| `list_groups` | Find server group definitions by title. |
| `get_group` | Read a server group definition and its revision by exact ID. |
| `create_group` | Create a server group with optional hostname matching. |
| `update_group` | Update selected server group fields by exact ID, with an optional revision check. |
| `delete_group` | Delete a server group definition by exact ID. |
| `set_server_groups` | Replace the manual group memberships for one server. |
| `test_monitor` | Evaluate a monitor expression against a server's latest saved sample. |
| `test_alert` | Evaluate an alert expression and render its message using a server's latest saved sample. |
| `search_alerts` | Search active and historical alert invocations, rather than alert definitions. |
| `search_snapshots` | Search server/group snapshots, optionally including verbose monitoring details. |
| `take_snapshot` | Capture the latest monitoring data for exactly one server or group. |
| `list_servers` | List connected workers, optionally filtering by hostname, group or enabled state. |
| `list_tags` | Find tag IDs for events, jobs and tickets. |
| `get_tag` | Read a tag's title, icon, notes and revision by exact ID. |
| `create_tag` | Create a tag with a title and optional ID, icon and notes. |
| `update_tag` | Update a tag by exact ID, with an optional revision check. |
| `delete_tag` | Delete a tag by exact ID. |
| `list_web_hooks` | Find existing Web Hooks by title. Returns IDs, titles and enabled status. |
| `get_web_hook` | Read a Web Hook's delivery settings and revision by exact ID. |
| `create_web_hook` | Save a Web Hook with a URL, HTTP method and optional request template. |
| `update_web_hook` | Update a Web Hook by exact ID, with an optional revision check. |
| `delete_web_hook` | Delete a Web Hook by exact ID. |
| `list_channels` | Find existing notification Channels by title. Returns IDs, titles and enabled status. |
| `get_channel` | Read a notification Channel's configuration and revision by exact ID. |
| `create_channel` | Create a notification Channel with optional recipients, a Web Hook or an event to run. |
| `update_channel` | Update a notification Channel by exact ID, with an optional revision check. |
| `delete_channel` | Delete a notification Channel by exact ID. |

Pages default to 25 rows, capped by `max_page_size`. Events, servers and lookup collections are paginated locally after fetching the authorized collection. xyOps paginates active jobs and job, alert and snapshot searches on the server. Each lookup collection has its own total and uses the requested offset/limit.

Updates, deletions and executions require exact IDs. Event creation requires an explicit `enabled` value. Ordinary events require category, plugin, targets and a server-selection algorithm. Workflows require a workflow object with nodes and connections. xyOps validates the full definition and permissions.

Event updates preserve omitted top-level fields. Supplied objects and arrays replace their saved values, including `params`, `triggers` and `workflow`. Read the definition first and include the values you want to retain. Stale revisions are rejected instead of silently overwriting newer changes.

`run_event` returns immediately with a job ID. Use `get_job` until `final` is true, or search with `event:EVENT_ID` or `tags:_error`. Launches accept parameter overrides and `input.data`, but not arbitrary event overrides, test-mode bypasses or local-file uploads.

### Job output

Use `list_active_jobs` to find job IDs for `get_job` or `tail_job_log`. Jobs are sorted by newest start time. Use `state` to narrow the list, for example `queued`, `active`, or `retry_delay`. The optional `event`, `category` and `server` filters take exact IDs. xyOps applies the caller's category and group restrictions before paging.

`get_job` includes structured output `data` and any console `output` stored inline with the job. Use the log tools when you need live console text or a completed log that was archived separately. All three tools are available in read-only mode and use the caller's API-key permissions. Download tokens and generated download URLs are not returned.

For a completed job, call `get_job_log` with `{"id":"JOB_ID"}`. The result includes `text`, the requested byte `offset`, a byte `next_offset`, and `truncated`. The default `max_bytes` is 32768 (32 KiB). If `truncated` is `true`, call again using the returned `next_offset`:

```json
{ "id": "JOB_ID", "offset": 32768, "max_bytes": 32768 }
```

Offsets count bytes in the uncompressed log. Pages preserve UTF-8 character boundaries, so please use the actual `next_offset` from each response. Archived gzip logs are decompressed automatically. The tool retains only the requested range and stops downloading when it detects more text; later pages reread the log from the beginning to reach their offset. A job with no available log returns empty text. Running jobs should use `tail_job_log` instead.

For live output, call `tail_job_log` with `{"id":"JOB_ID","max_bytes":32768}`. This returns immediately with recent `text`, `state`, `final`, `requested_bytes`, and `tail_only: true`. xyOps aligns the tail to log lines, so it can return less text than requested. The `truncated` flag describes additional clipping of this returned tail; a `false` value does not mean the text contains the entire log. An empty tail can mean the job is queued or has not produced output yet. When `final` is `true`, switch to `get_job_log` for the completed log.

You can repeat live-tail calls to inspect progress. Successive tails may overlap or miss intervening output from a busy job. They do not provide a lossless stream or hold the tool call open until completion. For continuous following, use `xy job stream JOB_ID` or the xyOps `stream_job` API.

For a completed workflow, call `get_workflow_job_outputs` with `{"id":"WORKFLOW_JOB_ID","limit":10}`. The result contains `rows`, `total`, `offset`, `limit`, and `next_offset`. Each row includes the child job ID, workflow `node` ID, result details, available inline `output`, and output `data`. Children are ordered by node ID, then execution order within the node, including repeated executions and retries. Use `next_offset` to request the next page while it is less than `total`.

Workflow `max_bytes` defaults to 8192 (8 KiB) per child's console output and per child's serialized output data. `output_truncated` identifies clipped inline text. Oversized data is returned as a text `data_preview` with `data_truncated: true`; otherwise `data` retains its original JSON value. `log_available` identifies a captured console log, while `log_inline` identifies output stored in the job record. Use `get_job_log` with the child's ID for an archived or truncated log, and `get_job` with `fields: ["data"]` for larger structured data, subject to the overall result limit.

Only direct children are returned. A nested workflow appears as a child with `type: "workflow"`; call `get_workflow_job_outputs` with that child's ID to inspect its children. Missing, expired or inaccessible children return an `error` in their row, while the remaining page is still returned. Every child lookup independently checks the caller's permissions.

All three tools accept `max_bytes` from 4 through 262144 (256 KiB). The overall `max_result_bytes` limit still applies, including JSON escaping and metadata. If a response exceeds it, reduce `max_bytes` or the workflow page `limit`.

### Tags and notification destinations

`list_tags`, `list_web_hooks` and `list_channels` accept a case-insensitive `title` filter and return summaries in ID order. Use the returned Web Hook and Channel IDs in event or alert actions.

Use `create_tag` with `{"tag":{"title":"Needs Review"}}`. This requires `create_tags`. xyOps generates the ID when you omit it, and the result includes the ID to use on events or tickets.

`create_web_hook` takes a `web_hook` object with `title`, `url` and an uppercase `method`. It also accepts optional `headers` as `{name, value}` objects and `body` as a template string. The URL, headers and body are write-only through MCP because they can contain credentials. `get_web_hook` returns the saved method and other delivery settings, along with the revision.

`create_channel` takes a `channel` object with `title` and optional recipients or actions. Use `users` for an array of usernames, `email` for a comma-separated list of addresses, and exact resource IDs for `web_hook` and `run_event`. `get_channel` returns those saved settings and the revision. New Web Hooks and Channels default to enabled. Set `enabled` to `false` when you want to configure one before using it in an action.

The update tools accept `id`, `changes` and an optional expected `revision`. The revision check runs before the write, so a concurrent edit can still land between the check and the write. Omitted fields are preserved. Supplied arrays replace the saved arrays, and an empty string clears an optional Channel link. Delete tools take the exact ID. xyOps enforces the caller's create, edit and delete privileges for each resource.

### Tickets

Create a ticket with `{"ticket":{"subject":"Backup failed","body":"Investigating the logs.","type":"issue"}}`. xyOps generates its ID, number and initial history. Ticket types and statuses follow your xyOps configuration, including custom values. This initial tool set supports text and metadata; file attachments, automatic job/alert templates and attached event definitions are not exposed.

Use `update_ticket` with `{"id":"TICKET_ID","changes":{"status":"closed"}}`. Omitted fields remain unchanged, while arrays such as `assignees`, `cc`, `notify` and `tags` replace their entire lists. Empty arrays clear those lists; an empty `category` or `server` clears that link. `due` is an absolute Unix timestamp in seconds (1980 or later), or `0` to clear it. Unlike events, tickets have no revision precondition, so concurrent edits to the same field can overwrite each other.

Use `comment_ticket` with `{"id":"TICKET_ID","body":"The backup is working again."}`. xyOps assigns the comment author and timestamp. Create/update return ticket summaries; comment also returns the new comment. Creating, updating and commenting may send notifications according to xyOps settings. These operations require `create_tickets`, `edit_tickets` and `delete_tickets` as appropriate; comments require `edit_tickets`.

### Monitoring

Use the definition `list_*` tools to find exact IDs. They return paginated summaries and accept a case-insensitive `title` filter. `list_plugins` also accepts `type`, such as `monitor`. The corresponding `get_*` tools return the full definition by ID. Use `fields` to select properties while retaining the ID and revision.

Create tools take a named object (`plugin`, `monitor`, `alert` or `group`) and return a summary with the ID and revision. Set `enabled` explicitly when creating a plugin or alert. For a Monitor Plugin, set `type` to `monitor` and supply the `command`, optional `script`, output `format` and target `groups`. The default output format is `text`. Set `groups` on the plugin, monitor and alert to scope all three to the same servers.

Update tools take `id` and `changes`. Pass the `revision` from the get tool to check for an intervening edit before submitting the changes. xyOps increments these definitions' revisions when it saves them. Another edit can still land between the check and the write. Omitted fields keep their current values, and supplied arrays replace the saved arrays. Read the definition again for the new revision. Delete tools take the exact definition ID.

For a group with selected servers, create it with `{"group":{"id":"mail","title":"Mail servers"}}`. The default hostname pattern matches no servers. Use `list_servers` to find each target's ID and current groups, then call `set_server_groups` for each target with its complete list of group IDs, including `mail`. This switches those servers to manual group assignment and requires `update_servers`. For servers using automatic assignment, you can instead set `hostname_match` on the group to an anchored regex matching the intended hostnames.

Call `test_monitor` with `server`, `source` and `data_type` to get a `value` or `fail: true` for an unresolved result. Call `test_alert` with `server`, `expression` and `message` to get a boolean `result` and the rendered `message`. These calls evaluate against the server's latest saved data without saving definitions or firing alerts. They require `edit_monitors` and `edit_alerts` respectively. All definition and membership tools use the caller's API key and xyOps applies its normal privilege and group checks.

`search_alerts` accepts queries such as `active:true`, `server:SERVER_ID` or `start:>=today`. `search_snapshots` accepts queries such as `type:group`, `groups:GROUP_ID` or `source:alert`. Both support `query`, `offset`, `limit`, `sort_by` and `sort_dir` (`1` ascending, `-1` descending), defaulting to newest IDs first. xyOps applies the API key's resource restrictions. Snapshot search omits heavy nested details unless `verbose` is `true`; use small pages with verbose results to stay within the response size limit.

`list_servers` returns connected worker summaries and IDs, excluding offline servers and conductor peers. `hostname` matches a case-insensitive substring, `group` matches an exact group ID, and `enabled` filters the enabled flag.

Use `take_snapshot` with either `{"server":"SERVER_ID"}` or `{"group":"GROUP_ID"}`, never both. This requires `create_snapshots` and stores the most recent monitoring sample; it does not start a watch or force a new sample. The result includes the snapshot ID and target. Group IDs can be found in server summaries or `get_event_options`.

API requests are not automatically retried. A lost connection after a mutation may leave its outcome uncertain; inspect xyOps before repeating it. Cancellation or shutdown does not undo accepted mutations or abort jobs already launched.

## Adding a tool

Every bundled `.js` file in `lib/mcp/tools/` exports one tool or an array of related tools. Each tool provides the following functions.

| Function | Contract |
| --- | --- |
| `describe()` | Synchronously returns `name`, `description`, a plain JSON `inputSchema`, and behavioral `annotations`. No API calls or other side effects. |
| `async run(args, context)` | Returns a JSON-serializable object or throws. Never writes stdout, reads stdin, or exits the process. |

The registry sorts and loads files once, checks exports/names, and compiles schemas. Helpers belong outside the tools directory. Duplicate names or malformed definitions stop startup.

The context supplies `callAPI(name, params)`, `readJobLog(id, offset, max_bytes)`, `signal`, `log`, and `limits`. HTTP scopes this context to the incoming key. Tool modules must use these context methods so every upstream call uses the correct credentials. `readJobLog` handles bounded raw-text downloads; JSON APIs use `callAPI`. Add newly required JSON methods to the shared boundary's read/write API allowlists. Calls use the existing SDK. Cancellation prevents subsequent API calls but cannot undo requests already sent.

Both transports invoke the same modules. A tool can combine API calls, simplify inputs and select useful outputs. The runtime validates arguments and returns structured data plus JSON text. Provide pagination or field selection for large results. Keep credentials and raw transport envelopes out of outputs and diagnostics.

## Tests

`npm run test:offline` includes schema, permission-boundary and wire-level STDIO/HTTP/HTTPS checks using fixtures, including compressed logs, byte pagination, live tails and workflow child output. The TLS key in `test/fixtures/mcp/` is a public test fixture, never a deployment credential.

`node test.js mcp` runs the live suite against `http://localhost:5522`. It requires administrator test credentials, an enabled category, the stock Shell Plugin and a connected worker. It creates disposable events/API keys and a draft ticket, runs harmless echo jobs including a workflow child, checks live tails and completed output, takes server/group snapshots, verifies restricted-key behavior over STDIO and concurrent HTTP requests, and cleans up its records. Monitoring tests require a worker in a group with a saved monitoring sample. The ticket remains a draft to suppress notifications; the suite deletes only snapshots it created and verifies their removal.
